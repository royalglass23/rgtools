import { createHash } from 'node:crypto'
import { asc, eq, inArray, or, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { auditLog, settings } from '@rgtools/db/schema'
import { lossReviewCases, lossReviewObservations, lossReviewSnapshots } from '@rgtools/db/schema-loss-review'
import { BOARD6_PUBLICATION_ENTITY, BOARD6_PUBLICATION_SETTING, board6ContentHash, board6DeliveryHash, parseBoard6Publication,
  type Board6Publication, type Board6PublicationMeta, type Board6PublicationResult, type StoredBoard6Publication } from '@/modules/kanban/board6-publication'
import { suggestionFromEvidence, type NormalizedLossCase } from './adapter'
import { emptyReviewValues, isRecord } from './domain'
import type { LossReviewDatabase } from './repository'

type Reader = Pick<LossReviewDatabase, 'select'>
const ACTION = 'kanban.loss-review.accepted', REJECTED = 'kanban.loss-review.rejected'
interface PublicationEvent extends Board6PublicationMeta {
  version: 1
  publisher: 'kanban-bot'
  hash: string
  outcome: Board6PublicationResult['outcome']
}
function stored(value: string | undefined): StoredBoard6Publication | null {
  if (value === undefined || value === 'null') return null
  const parsed: unknown = JSON.parse(value)
  if (!isRecord(parsed) || parsed.version !== 1 || typeof parsed.hash !== 'string' || typeof parsed.contentHash !== 'string' || !isRecord(parsed.meta) || typeof parsed.meta.publicationId !== 'string') throw new Error('Stored Board 6 publication is invalid.')
  return parsed as unknown as StoredBoard6Publication
}
export async function readLatestBoard6PublicationMeta(database: Reader = db): Promise<Board6PublicationMeta | null> {
  const [row] = await database.select({ value: settings.value }).from(settings).where(eq(settings.key, BOARD6_PUBLICATION_SETTING))
  return stored(row?.value)?.meta ?? null
}
export async function readBoard6PublicationVersion(database: Reader = db): Promise<string | null> {
  const [row] = await database.select({ id: sql<string | null>`(${settings.value}::jsonb)->'meta'->>'publicationId'` }).from(settings).where(eq(settings.key, BOARD6_PUBLICATION_SETTING))
  return row?.id ?? null
}

/** Authenticated publisher ingestion only; never a staff review or operational writer. */
export async function publishBoard6Publication(input: Board6Publication, database: LossReviewDatabase = db, now = new Date()): Promise<Board6PublicationResult> {
  const publication = parseBoard6Publication(input, now)
  const hash = board6DeliveryHash(publication), contentHash = board6ContentHash(publication)
  try {
    return await database.transaction(async tx => {
      // Same population lock as the saved-file importer, then stable case locks.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(410, 1)`)
      await tx.insert(settings).values({ key: BOARD6_PUBLICATION_SETTING, value: 'null' }).onConflictDoNothing({ target: settings.key })
      const [latestRow] = await tx.select().from(settings).where(eq(settings.key, BOARD6_PUBLICATION_SETTING)).for('update')
      const [retry] = await tx.select().from(auditLog).where(eq(auditLog.id, publication.publicationId))
      if (retry) {
        const event = retry.detail as PublicationEvent | null
        if (retry.entityType !== BOARD6_PUBLICATION_ENTITY || ![ACTION, REJECTED].includes(retry.action) || event?.hash !== hash) return { outcome: 'conflict', publicationId: publication.publicationId, duplicate: false }
        return { outcome: event.outcome, publicationId: publication.publicationId, duplicate: true }
      }
      // A manually imported snapshot UUID is not a reusable publisher identity.
      const [snapshotCollision] = await tx.select({ id: lossReviewSnapshots.id }).from(lossReviewSnapshots).where(eq(lossReviewSnapshots.id, publication.publicationId))
      if (snapshotCollision) return { outcome: 'conflict', publicationId: publication.publicationId, duplicate: false }
      const latest = stored(latestRow.value)
      let outcome: Board6PublicationResult['outcome'] = !latest || latest.contentHash !== contentHash ? 'published' : 'no_change'
      if (latest && (publication.sourceAsOf < latest.meta.sourceAsOf || publication.sourceAsOf === latest.meta.sourceAsOf && publication.generatedAt < latest.meta.generatedAt)) outcome = 'stale'
      else if (latest && publication.sourceAsOf === latest.meta.sourceAsOf && publication.generatedAt === latest.meta.generatedAt && latest.contentHash !== contentHash) outcome = 'ambiguous'
      const ordered = publication.cases.slice().sort((a, b) => a.jobUuid.localeCompare(b.jobUuid))
      const identities = ordered.length ? await tx.select().from(lossReviewCases)
        .where(or(inArray(lossReviewCases.jobUuid, ordered.map(row => row.jobUuid)), inArray(lossReviewCases.jobNumber, ordered.map(row => row.jobNumber))))
        .orderBy(asc(lossReviewCases.jobUuid)).for('update') : []
      const byUuid = new Map(identities.map(row => [row.jobUuid, row])), byNumber = new Map(identities.map(row => [row.jobNumber, row]))
      for (const row of ordered) {
        if (byUuid.get(row.jobUuid)?.jobNumber && byUuid.get(row.jobUuid)!.jobNumber !== row.jobNumber || byNumber.get(row.jobNumber)?.jobUuid && byNumber.get(row.jobNumber)!.jobUuid !== row.jobUuid) return { outcome: 'conflict', publicationId: publication.publicationId, duplicate: false }
      }
      const sourceIds = [...new Set(identities.map(row => row.latestSnapshotId))]
      if (sourceIds.length) {
        const priorSources = await tx.select({ sourceAsOf: lossReviewSnapshots.sourceAsOf }).from(lossReviewSnapshots).where(inArray(lossReviewSnapshots.id, sourceIds))
        if (priorSources.some(row => Date.parse(row.sourceAsOf) > Date.parse(publication.sourceAsOf))) outcome = 'stale'
      }
      const meta: Board6PublicationMeta = { publicationId: publication.publicationId, boardDate: publication.boardDate, sourceAsOf: publication.sourceAsOf, generatedAt: publication.generatedAt, receivedAt: now.toISOString(), coverage: publication.coverage, caseCount: ordered.length, displayCount: ordered.filter(row => row.board6 !== null).length }
      const accepted = outcome === 'published' || outcome === 'no_change'
      const event: PublicationEvent = { ...meta, version: 1, publisher: 'kanban-bot', hash, outcome }
      await tx.insert(auditLog).values({ id: publication.publicationId, actorId: null, entityType: BOARD6_PUBLICATION_ENTITY, action: accepted ? ACTION : REJECTED, targetId: null, detail: event, createdAt: now })
      if (!accepted) return { outcome, publicationId: publication.publicationId, duplicate: false }
      const priorObservations = sourceIds.length ? await tx.select().from(lossReviewObservations).where(inArray(lossReviewObservations.snapshotId, sourceIds)) : []
      const priorByCase = new Map(priorObservations.map(row => [`${row.snapshotId}:${row.jobUuid}`, row.data as NormalizedLossCase]))
      const rawMappingText = JSON.stringify(ordered.map(row => ({ uuid: row.jobUuid, job_number: row.jobNumber })))
      await tx.insert(lossReviewSnapshots).values({ id: publication.publicationId, importHash: createHash('sha256').update(`kanban-board6:${hash}`).digest('hex'), sourceHash: hash,
        mappingHash: createHash('sha256').update(rawMappingText).digest('hex'), rawPacketText: JSON.stringify(publication), rawMappingText,
        sourceAsOf: publication.sourceAsOf, generatedAt: publication.generatedAt, sourceReference: `Kanban Board 6 publication ${publication.publicationId}`,
        coverage: publication.coverage, importedBy: null, sourceKind: 'kanban-bot', importedAt: now })
      if (ordered.length) {
        await tx.insert(lossReviewCases).values(ordered.map(row => ({ jobUuid: row.jobUuid, jobNumber: row.jobNumber,
          baselineLegacy: byUuid.get(row.jobUuid)?.baselineLegacy ?? { ...emptyReviewValues() }, baselineSnapshotId: byUuid.get(row.jobUuid)?.baselineSnapshotId ?? publication.publicationId,
          latestSnapshotId: publication.publicationId }))).onConflictDoUpdate({ target: lossReviewCases.jobUuid, set: { latestSnapshotId: publication.publicationId } })
        await tx.insert(lossReviewObservations).values(ordered.map(row => {
          const evidence = row.evidence.slice().sort((a, b) => a.sourceId.localeCompare(b.sourceId))
          const suggestion = suggestionFromEvidence(evidence)
          const identity = byUuid.get(row.jobUuid)
          const previous = identity ? priorByCase.get(`${identity.latestSnapshotId}:${row.jobUuid}`) : undefined
          const data: NormalizedLossCase = { jobUuid: row.jobUuid, jobNumber: row.jobNumber, customer: row.customer, site: row.site,
            board6: row.board6 ? { sourceAsOf: publication.boardDate, cells: row.board6 } : null,
            legacy: previous?.legacy ?? identity?.baselineLegacy ?? { ...emptyReviewValues() }, suggestion, evidence,
            uncertainty: [suggestion ? 'Unreviewed conservative source suggestion; authenticity and interpretation need human review.' : 'Missing, conflicting or unsupported evidence; keep Unknown unless a human explicitly corrects the entry.'] }
          return { snapshotId: publication.publicationId, jobUuid: row.jobUuid, data }
        }))
      }
      await tx.update(settings).set({ value: JSON.stringify({ version: 1, hash, contentHash, meta } satisfies StoredBoard6Publication), updatedAt: now, updatedBy: null }).where(eq(settings.id, latestRow.id))
      return { outcome, publicationId: publication.publicationId, duplicate: false }
    })
  } catch (error) {
    // Another board can race this globally unique publication ID. Do not expose SQL.
    const cause = error instanceof Error && 'cause' in error ? error.cause : error
    if (isRecord(cause) && cause.code === '23505' && ['audit_log_pkey', 'loss_review_snapshots_pkey'].includes(String(cause.constraint))) return { outcome: 'conflict', publicationId: publication.publicationId, duplicate: false }
    throw error
  }
}
