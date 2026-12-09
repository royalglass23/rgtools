import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { quoteDiaryNotes, quoteDiaryRevisions, quoteEngagement, quoteEvents, quotes } from '@rgtools/db/schema'
import { db } from '@/lib/db'
import { createServiceM8WriteRequestFromEnv } from '@/lib/servicem8/client'
import { deliverQuoteDiaryNote } from './job-diary-delivery'
import { quoteDiaryEvents, type DiaryViewerEvent } from './job-diary-events'
import { QUOTE_DEAD_AFTER_MS } from './score'

const noteTime = new Intl.DateTimeFormat('en-NZ', {
  timeZone: 'Pacific/Auckland', year: 'numeric', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})
const maxQuotesPerScan = 100
const maxDeliveryAttempts = 20
const retryDelayMs = 30 * 60_000
const eventSettleMs = 30_000
// The tracker hashes this fallback when it has no address or IP tracking is off.
const unknownIpHash = createHash('sha256').update('unknown').digest('hex')

type DiaryScope = { jobUuid: string } | { allJobs: true }

async function collectNotes(enabledAt: Date, until: Date, jobUuid?: string) {
  return db.transaction(async tx => {
    const lock = await tx.execute<{ acquired: boolean }>(sql`select pg_try_advisory_xact_lock(421, 1) as acquired`)
    if (!lock.rows[0]?.acquired) return 0

    const from = sql`greatest(${quoteDiaryRevisions.scannedUntil}, ${enabledAt.toISOString()}::timestamptz, ${quoteDiaryRevisions.revisionAt})`
    const deadline = sql`${quoteDiaryRevisions.revisionAt} + ${QUOTE_DEAD_AFTER_MS / 1000} * interval '1 second'`
    const end = sql`least(${quoteDiaryRevisions.endedAt}, ${until.toISOString()}::timestamptz)`
    const candidates = await tx.select({
      id: quotes.id, jobUuid: quotes.servicem8Uuid,
      revisionAt: quoteDiaryRevisions.revisionAt, from: sql<string>`${from}::text`, until: sql<string>`${end}::text`,
      pdfFingerprint: quoteDiaryRevisions.pdfFingerprint,
      forwardingSuspected: quoteEngagement.forwardingSuspected,
    }).from(quoteDiaryRevisions).innerJoin(quotes, eq(quotes.id, quoteDiaryRevisions.quoteId))
      .leftJoin(quoteEngagement, eq(quoteEngagement.quoteId, quotes.id))
      .where(and(jobUuid ? sql`lower(${quotes.servicem8Uuid}) = ${jobUuid}` : undefined,
        sql`${quotes.servicem8Uuid} ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        and (${deadline} >= ${from} and ${deadline} < ${end}
          or exists (select 1 from ${quoteEvents} as diary_event where diary_event.quote_id = ${quotes.id}
            and diary_event.created_at >= ${from} and diary_event.created_at < ${end}))`))
      .orderBy(from, asc(quotes.id), asc(quoteDiaryRevisions.revisionAt)).limit(maxQuotesPerScan)
    if (!candidates.length) return 0

    const firstRevision = new Date(Math.min(...candidates.map(quote => quote.revisionAt.getTime())))
    const viewerEvents = await tx.select({
      quoteId: quoteEvents.quoteId, id: quoteEvents.id, createdAt: quoteEvents.createdAt,
      eventType: quoteEvents.eventType, deviceType: quoteEvents.deviceType,
      scrollDepth: quoteEvents.scrollDepth, durationMs: quoteEvents.durationMs, pageNumber: quoteEvents.pageNumber,
      pdfRevisionFingerprint: quoteEvents.pdfRevisionFingerprint,
      recordedIpHash: sql<string | null>`nullif(${quoteEvents.ipHash}, ${unknownIpHash})`,
    }).from(quoteEvents)
      .where(and(inArray(quoteEvents.quoteId, [...new Set(candidates.map(quote => quote.id))]),
        gte(quoteEvents.createdAt, firstRevision), sql`${quoteEvents.createdAt} < ${until.toISOString()}::timestamptz`))
      .orderBy(asc(quoteEvents.createdAt), asc(quoteEvents.id))

    const byQuote = new Map<string, DiaryViewerEvent[]>()
    for (const event of viewerEvents) {
      const existing = byQuote.get(event.quoteId)
      if (existing) existing.push(event)
      else byQuote.set(event.quoteId, [event])
    }

    const notes = candidates.flatMap(quote => {
      const { revisionAt } = quote
      return quoteDiaryEvents({
        revisionAt, pdfFingerprint: quote.pdfFingerprint, enabledAt, from: new Date(quote.from), until: new Date(quote.until),
        events: byQuote.get(quote.id) ?? [], forwardingSuspected: quote.forwardingSuspected ?? false,
      }).map(event => ({
        quoteId: quote.id, jobUuid: quote.jobUuid, eventKey: event.key, occurredAt: event.at, retryAfter: until,
        note: `RGTools Quote Tracker · ${event.label}\n${event.reason}\nActivity: ${noteTime.format(event.at)}\nQuote revision: ${noteTime.format(revisionAt)}`,
      }))
    })
    const inserted = notes.length ? await tx.insert(quoteDiaryNotes).values(notes).onConflictDoNothing({
      target: [quoteDiaryNotes.quoteId, quoteDiaryNotes.eventKey],
    }).returning({ id: quoteDiaryNotes.id }) : []
    await tx.insert(quoteDiaryRevisions).values(candidates.map(quote => ({
      quoteId: quote.id, revisionAt: quote.revisionAt, pdfFingerprint: quote.pdfFingerprint, scannedUntil: new Date(quote.until),
    }))).onConflictDoUpdate({
      target: [quoteDiaryRevisions.quoteId, quoteDiaryRevisions.revisionAt],
      set: { scannedUntil: sql`excluded.scanned_until` },
    })
    return inserted.length
  }, { isolationLevel: 'repeatable read' })
}

export async function syncQuoteJobDiary(enabledAt: Date, scope: DiaryScope, options = {
  request: createServiceM8WriteRequestFromEnv({ timeoutMs: 2500, retry: { maxAttempts: 1 } }),
  now: new Date(),
}) {
  const { now, request } = options
  const until = new Date(now.getTime() - eventSettleMs)
  if (until <= enabledAt) return { queued: 0, delivered: 0, failed: 0 }
  const jobUuid = 'jobUuid' in scope ? scope.jobUuid.toLowerCase() : undefined
  if ('jobUuid' in scope && !jobUuid) throw new Error('Quote Job Diary pilot requires a job UUID.')
  const queued = await collectNotes(enabledAt, until, jobUuid)
  let delivered = 0
  let failed = 0
  const stopAfter = Date.now() + 38_000
  for (let attempt = 0; attempt < maxDeliveryAttempts && Date.now() < stopAfter; attempt++) {
    const result = await db.transaction(async tx => {
      const [entry] = await tx.select().from(quoteDiaryNotes)
        .where(and(jobUuid ? eq(quoteDiaryNotes.jobUuid, jobUuid) : undefined,
          isNull(quoteDiaryNotes.deliveredAt), gte(quoteDiaryNotes.occurredAt, enabledAt), lte(quoteDiaryNotes.retryAfter, now), sql`
          not exists (select 1 from ${quoteDiaryNotes} as prior
            where prior.quote_id = ${quoteDiaryNotes.quoteId} and prior.delivered_at is null
              and prior.occurred_at >= ${enabledAt.toISOString()}::timestamptz
              and (prior.occurred_at, prior.event_key) < (${quoteDiaryNotes.occurredAt}, ${quoteDiaryNotes.eventKey}))`))
        .orderBy(asc(quoteDiaryNotes.occurredAt), asc(quoteDiaryNotes.eventKey))
        .limit(1).for('update', { skipLocked: true })
      if (!entry) return 'empty'
      try {
        await deliverQuoteDiaryNote(entry, request)
      } catch {
        await tx.update(quoteDiaryNotes).set({ retryAfter: new Date(now.getTime() + retryDelayMs) }).where(eq(quoteDiaryNotes.id, entry.id))
        return 'failed'
      }
      await tx.update(quoteDiaryNotes).set({ deliveredAt: now }).where(eq(quoteDiaryNotes.id, entry.id))
      return 'delivered'
    })
    if (result === 'empty') break
    if (result === 'failed') failed++
    else delivered++
  }
  return { queued, delivered, failed }
}
