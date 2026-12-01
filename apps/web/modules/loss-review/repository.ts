import { createHash } from 'node:crypto'
import { and, asc, eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { auditLog } from '@rgtools/db/schema'
import { lossReviewCases, lossReviewDecisions, lossReviewObservations, lossReviewSnapshots } from '@rgtools/db/schema-loss-review'
import { parseSavedPacket, type NormalizedLossCase, type NormalizedLossPacket } from './adapter'
import { UUID, hasLegacyEntry, isRecord, validateDecision, LossReviewError, type DecisionAction, type LossDecision, type LossReviewActor, type LossReviewCase, type LossReviewValues, type SaveDecisionInput } from './domain'

export type LossReviewDatabase = Pick<typeof db, 'select' | 'transaction'>
type Reader = Pick<LossReviewDatabase, 'select'>
export const LOSS_REVIEW_AUDIT_ENTITY = 'loss-review.decision'
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (isRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}
const hash = (value: unknown) => createHash('sha256').update(stable(value)).digest('hex')
function decisionRow(row: typeof lossReviewDecisions.$inferSelect): LossDecision {
  return { id: row.id, revision: row.revision, action: row.action as DecisionAction, values: row.values as LossReviewValues, evidenceIds: row.evidenceIds, explanation: row.explanation, actorId: row.actorId, reviewerName: row.reviewerName, reviewedAt: row.reviewedAt.toISOString(), snapshotId: row.snapshotId }
}
async function readCases(database: Reader, jobUuid?: string): Promise<LossReviewCase[]> {
  const rows = await database.select({ identity: lossReviewCases, snapshot: lossReviewSnapshots, observation: lossReviewObservations.data })
    .from(lossReviewCases)
    .innerJoin(lossReviewSnapshots, eq(lossReviewCases.latestSnapshotId, lossReviewSnapshots.id))
    .innerJoin(lossReviewObservations, and(eq(lossReviewObservations.jobUuid, lossReviewCases.jobUuid), eq(lossReviewObservations.snapshotId, lossReviewCases.latestSnapshotId)))
    .where(jobUuid ? eq(lossReviewCases.jobUuid, jobUuid) : undefined)
    .orderBy(asc(lossReviewCases.jobNumber))
  if (!rows.length) return []
  const decisions = await database.select().from(lossReviewDecisions).where(jobUuid ? eq(lossReviewDecisions.jobUuid, jobUuid) : undefined).orderBy(asc(lossReviewDecisions.revision))
  return rows.map(({ identity, snapshot, observation }) => {
    const source = observation as NormalizedLossCase
    const history = decisions.filter(item => item.jobUuid === identity.jobUuid).map(decisionRow)
    const decision = history.at(-1) ?? null
    const legacyConflict = stable(identity.baselineLegacy) !== stable(source.legacy) && decision?.snapshotId !== snapshot.id
    return { jobUuid: identity.jobUuid, jobNumber: identity.jobNumber, board6: source.board6 ?? null, customer: source.customer, site: source.site, snapshotId: snapshot.id, sourceAsOf: snapshot.sourceAsOf, generatedAt: snapshot.generatedAt, importedAt: snapshot.importedAt.toISOString(), coverage: snapshot.coverage, legacy: identity.baselineLegacy, incomingLegacy: source.legacy, suggestion: source.suggestion, evidence: source.evidence, uncertainty: source.uncertainty, decision, history, revision: identity.revision, reviewState: legacyConflict ? 'Existing entry needs reconciliation' : decision ? decision.values.clientReason === 'Unknown' ? 'Reviewed — Unknown' : 'Confirmed' : hasLegacyEntry(identity.baselineLegacy) ? 'Existing entry needs reconciliation' : 'Needs review', needsRereview: decision !== null && decision.snapshotId !== snapshot.id, legacyConflict }
  })
}
export async function readLossReviewCases(database: LossReviewDatabase = db): Promise<LossReviewCase[]> {
  return readCases(database)
}
export async function readLossReviewCase(jobUuid: string, database: LossReviewDatabase = db): Promise<LossReviewCase | null> {
  if (!UUID.test(jobUuid)) throw new LossReviewError('Invalid job identity.')
  return (await readCases(database, jobUuid.toLowerCase()))[0] ?? null
}

// Internal saved-file import seam. No route, source collection, sender or operational
// writer calls this function. Real data imports require their own authorization.
export async function importLossReviewPacket(packet: NormalizedLossPacket, actor: LossReviewActor, database: LossReviewDatabase = db): Promise<{ snapshotId: string; duplicate: boolean; caseCount: number }> {
  if (!UUID.test(actor.id) || !actor.name.trim()) throw new LossReviewError('An authenticated import reviewer is required.')
  const verified = parseSavedPacket(packet.rawPacketText, packet.rawMappingText, { sourceReference: packet.sourceReference, coverage: packet.coverage, generatedAt: packet.generatedAt })
  if (packet.importHash !== verified.importHash || stable(packet) !== stable(verified)) throw new LossReviewError('Saved packet identity changed; parse the original inputs again.')
  return database.transaction(async tx => {
    // Imports lock the population once, then lock existing jobs in stable order.
    // Human saves use the same per-job row locks and cannot be overwritten by import.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(410, 1)`)
    const [existing] = await tx.select().from(lossReviewSnapshots).where(eq(lossReviewSnapshots.importHash, verified.importHash))
    if (existing) return { snapshotId: existing.id, duplicate: true, caseCount: verified.cases.length }
    for (const item of [...verified.cases].sort((a, b) => a.jobUuid.localeCompare(b.jobUuid))) {
      const [identity] = await tx.select().from(lossReviewCases).where(eq(lossReviewCases.jobUuid, item.jobUuid)).for('update')
      const [sameNumber] = await tx.select().from(lossReviewCases).where(eq(lossReviewCases.jobNumber, item.jobNumber))
      if ((identity && identity.jobNumber !== item.jobNumber) || (sameNumber && sameNumber.jobUuid !== item.jobUuid)) throw new LossReviewError('Saved job identity conflicts with an existing review.', 'conflict')
      if (identity) {
        const [latest] = await tx.select().from(lossReviewSnapshots).where(eq(lossReviewSnapshots.id, identity.latestSnapshotId))
        if (latest && Date.parse(verified.sourceAsOf) < Date.parse(latest.sourceAsOf)) throw new LossReviewError('An older saved snapshot cannot replace the current review evidence.', 'conflict')
      }
    }
    const [snapshot] = await tx.insert(lossReviewSnapshots).values({ importHash: verified.importHash, sourceHash: verified.sourceHash, mappingHash: verified.mappingHash, rawPacketText: verified.rawPacketText, rawMappingText: verified.rawMappingText, sourceAsOf: verified.sourceAsOf, generatedAt: verified.generatedAt, sourceReference: verified.sourceReference, coverage: verified.coverage, importedBy: actor.id }).returning()
    for (const item of verified.cases) {
      await tx.insert(lossReviewCases).values({ jobUuid: item.jobUuid, jobNumber: item.jobNumber, baselineLegacy: item.legacy, baselineSnapshotId: snapshot.id, latestSnapshotId: snapshot.id }).onConflictDoUpdate({ target: lossReviewCases.jobUuid, set: { latestSnapshotId: snapshot.id } })
      await tx.insert(lossReviewObservations).values({ snapshotId: snapshot.id, jobUuid: item.jobUuid, data: item })
    }
    return { snapshotId: snapshot.id, duplicate: false, caseCount: verified.cases.length }
  })
}

export async function saveLossReviewDecision(input: SaveDecisionInput, actor: LossReviewActor, database: LossReviewDatabase = db): Promise<{ decision: LossDecision; duplicate: boolean }> {
  if (!isRecord(input) || !UUID.test(input.jobUuid) || !UUID.test(input.requestId) || !UUID.test(input.expectedSnapshotId) || !UUID.test(actor.id) || !actor.name.trim()) throw new LossReviewError('Invalid human review request.')
  const requestHash = hash({ ...input, values: isRecord(input.values) ? { ...input.values, reviewerAndDate: '' } : input.values, actorId: actor.id })
  return database.transaction(async tx => {
    const [identity] = await tx.select().from(lossReviewCases).where(eq(lossReviewCases.jobUuid, input.jobUuid)).for('update')
    if (!identity) throw new LossReviewError('This saved review job no longer exists.', 'not_found')
    const [retry] = await tx.select().from(lossReviewDecisions).where(eq(lossReviewDecisions.requestId, input.requestId))
    if (retry) {
      if (retry.requestHash !== requestHash || retry.jobUuid !== input.jobUuid || retry.actorId !== actor.id) throw new LossReviewError('This save request was already used for a different decision.', 'conflict')
      return { decision: decisionRow(retry), duplicate: true }
    }
    const row = (await readCases(tx, input.jobUuid))[0]
    if (!row) throw new LossReviewError('This saved review job no longer exists.', 'not_found')
    const now = new Date()
    const validated = validateDecision(input, row, actor, now)
    const [decision] = await tx.insert(lossReviewDecisions).values({ requestId: input.requestId, requestHash, jobUuid: input.jobUuid, revision: identity.revision + 1, action: input.action, values: validated.values, evidenceIds: [...input.evidenceIds], explanation: input.explanation, actorId: actor.id, reviewerName: actor.name, reviewedAt: now, snapshotId: input.expectedSnapshotId }).returning()
    await tx.update(lossReviewCases).set({ revision: decision.revision }).where(eq(lossReviewCases.jobUuid, input.jobUuid))
    await tx.insert(auditLog).values({ actorId: actor.id, entityType: LOSS_REVIEW_AUDIT_ENTITY, action: `loss-review.${input.action}`, targetId: decision.id, detail: { jobUuid: input.jobUuid, decisionId: decision.id, revision: decision.revision, previousRevision: identity.revision, snapshotId: input.expectedSnapshotId, action: input.action } })
    return { decision: decisionRow(decision), duplicate: false }
  })
}
