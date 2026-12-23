import { createHash } from 'node:crypto'
import { and, eq, gte, lt, or, sql } from 'drizzle-orm'
import { quoteEvents, quotes } from '@rgtools/db/schema'
import { db } from '@/lib/db'
import { createServiceM8WriteRequestFromEnv, type ServiceM8FetchRequest } from '@/lib/servicem8/client'
import { isActiveLink } from './expiry'
import {
  configuredProposalPilotJobUuid, proposalPilotStorageKey, PROPOSAL_PILOT_JOB_NUMBER,
} from './proposal-pilot'

const noteMarker = 'RGTools internal proposal engagement [R260208]'
type Delivery = 'created' | 'updated' | 'unchanged'

export function proposalPilotNoteUuid(jobUuid: string): string {
  const bytes = createHash('sha256').update(`rgtools:proposal-engagement:r260208:${jobUuid.toLowerCase()}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`
}

export async function deliverProposalPilotSummary(
  jobUuid: string, viewedDetails: boolean, request: ServiceM8FetchRequest,
): Promise<{ status: Delivery; noteUuid: string }> {
  if (jobUuid.toLowerCase() !== configuredProposalPilotJobUuid()) {
    throw new Error('Proposal engagement sync is restricted to the configured internal job.')
  }
  const noteUuid = proposalPilotNoteUuid(jobUuid)
  const path = `/dbonote/${noteUuid}.json`
  const prefix = `${noteMarker}\nProposal opened.`
  const full = `${prefix}\nQuote details viewed.`
  const note = viewedDetails ? full : prefix
  async function read(): Promise<string | null> {
    const response = await request(path)
    if (response.status === 404) return null
    if (!response.ok) throw new Error('ServiceM8 could not read the internal proposal engagement note.')
    const value = await response.json() as { uuid?: string; related_object?: string; related_object_uuid?: string; active?: string | number; note?: string } | null
    if (!value || value.uuid?.toLowerCase() !== noteUuid ||
        value.related_object?.toLowerCase() !== 'job' ||
        value.related_object_uuid?.toLowerCase() !== jobUuid.toLowerCase() ||
        ![1, '1'].includes(value.active ?? '') ||
        (value.note !== prefix && value.note !== full)) {
      throw new Error('ServiceM8 returned an unexpected or staff-edited proposal engagement note.')
    }
    return value.note
  }
  const current = await read()
  if (current === note || current === full) return { status: 'unchanged', noteUuid }
  const status = current ? 'updated' : 'created'
  try {
    await request(current ? path : '/note.json', {
      method: 'POST',
      body: JSON.stringify(current ? { note } : { uuid: noteUuid, related_object: 'job', related_object_uuid: jobUuid, note }),
    })
  } catch {
    // A timeout does not establish that ServiceM8 rejected the write.
  }
  const confirmed = await read()
  if (confirmed !== note && confirmed !== full) throw new Error('ServiceM8 did not confirm the internal proposal engagement summary.')
  return { status, noteUuid }
}

export async function syncProposalPilotEngagement() {
  const jobUuid = configuredProposalPilotJobUuid()
  if (!jobUuid) throw new Error('The internal proposal pilot is not configured.')
  return db.transaction(async tx => {
    // Coordinate with link generation and other manual sync attempts for this job.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('quote-tracker'), hashtext(${jobUuid}))`)
    const [quote] = await tx.select({
      id: quotes.id, code: quotes.shortCode, key: quotes.pdfStorageKey, createdAt: quotes.createdAt,
      expiresAt: quotes.expiresAt, archivedAt: quotes.archivedAt,
    }).from(quotes).where(and(eq(quotes.servicem8Uuid, jobUuid), eq(quotes.workOrderId, PROPOSAL_PILOT_JOB_NUMBER))).limit(1)
    if (!quote?.code || !quote.expiresAt || !isActiveLink(quote.expiresAt, quote.archivedAt) ||
        quote.key !== proposalPilotStorageKey(quote.code)) {
      throw new Error('No active protected R260208 proposal link is available for sync.')
    }
    const events = await tx.selectDistinct({ type: quoteEvents.eventType, page: quoteEvents.pageNumber })
      .from(quoteEvents).where(and(
        eq(quoteEvents.quoteId, quote.id),
        eq(quoteEvents.ipHash, 'proposal-pilot'),
        gte(quoteEvents.createdAt, quote.createdAt),
        lt(quoteEvents.createdAt, quote.expiresAt),
        or(eq(quoteEvents.eventType, 'open'), and(eq(quoteEvents.eventType, 'page_view'), eq(quoteEvents.pageNumber, 1))),
      ))
    if (!events.some(event => event.type === 'open')) return { status: 'no-activity' } as const
    const request = createServiceM8WriteRequestFromEnv({ timeoutMs: 5000, retry: { maxAttempts: 1 } })
    return deliverProposalPilotSummary(jobUuid, events.some(event => event.type === 'page_view'), request)
  })
}
