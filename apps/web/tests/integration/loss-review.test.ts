import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { Pool, neonConfig } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-serverless'
import { eq, sql } from 'drizzle-orm'
import { auditLog, users } from '@rgtools/db/schema'
import { lossReviewCases, lossReviewDecisions, lossReviewObservations, lossReviewSnapshots } from '@rgtools/db/schema-loss-review'

const boundary = vi.hoisted(() => ({ database: null as unknown, userId: null as string | null }))
vi.mock('@/lib/db', () => ({ get db() { return boundary.database } }))
vi.mock('@/lib/auth', () => ({ auth: async () => boundary.userId ? { user: { id: boundary.userId, role: 'admin' } } : null }))
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), cache: <T,>(fn: T) => fn }))
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }))

import { parseSavedPacket } from '@/modules/loss-review/adapter'
import { emptyReviewValues, type SaveDecisionInput } from '@/modules/loss-review/domain'
import { importLossReviewPacket, readLossReviewCase, readLossReviewCases, saveLossReviewDecision } from '@/modules/loss-review/repository'
import { saveLossReviewAction } from '@/modules/loss-review/actions'
import { requireLossReviewUser } from '@/modules/loss-review/permissions'

const url = 'postgresql://rg410@127.0.0.1:55450/rg410_loss_review?sslmode=disable'
const admin = { id: '41000000-0000-4000-8000-000000000001', name: 'Fictional Admin' }
const staffId = '41000000-0000-4000-8000-000000000002'
const jobUuid = '41000000-0000-4000-8000-000000000010'
const mapping = { cases: [{ uuid: jobUuid, job_number: 'SYN-410', customer: 'Fictional client', site: 'Fictional site' }] }
let pool: Pool
let database: ReturnType<typeof drizzle>
type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

async function fixtureWrite(work: (tx: Transaction) => Promise<unknown>) {
  const sentinel = process.env.RG410_TEST_DATABASE_SENTINEL
  if (process.env.RG410_TEST_DATABASE_URL !== url || !sentinel || !/^[a-f0-9]{64}$/.test(sentinel)) throw new Error('Owned RG410 fixture URL and sentinel required')
  return database.transaction(async tx => {
    const proof = await tx.execute(sql`SELECT current_database() AS database, current_user AS role, host(inet_server_addr()) AS host, inet_server_port() AS port, sentinel FROM rgtools_e2e.database_sentinel WHERE id=1`)
    const row = proof.rows[0]
    if (row?.database !== 'rg410_loss_review' || row.role !== 'rg410' || row.host !== '127.0.0.1' || row.port !== 55450 || row.sentinel !== sentinel) throw new Error('Refusing fixture mutation: wrong database identity or sentinel')
    return work(tx)
  })
}
function packet(legacy: Record<string, unknown> = emptyReviewValues(), statement = 'We chose another supplier because their price was lower.', day = '2026-12-01') {
  return {
    schema_version: 1, source_as_of: day, send_enabled: false, live_changes_enabled: false, reminders: 'On hold', queued_messages: [],
    rows: [{ jobNumber: 'SYN-410', confirmed: { jobNumber: 'SYN-410', ...legacy },
      suggestion: { ...emptyReviewValues(), jobNumber: 'SYN-410', outcome: 'Lost', clientReason: 'Price / budget', explanation: statement, evidenceBasis: 'Client-confirmed', sourceAndDate: `synthetic-note / ${day}` },
      evidence: [{ jobNumber: 'SYN-410', sourceId: 'synthetic-note', evidenceDate: day, basis: 'Client-confirmed', text: statement, synthetic: true }],
      uncertainty: ['Synthetic evidence; human context check required.'], reviewStatus: 'Needs human review' }],
  }
}
async function importPacket(raw = packet()) {
  return importLossReviewPacket(parseSavedPacket(raw, mapping, { sourceReference: 'Fictional saved packet', coverage: 'Synthetic notes only' }), admin, database)
}
async function request(action: SaveDecisionInput['action'] = 'confirm'): Promise<SaveDecisionInput> {
  const row = await readLossReviewCase(jobUuid, database)
  if (!row) throw new Error('Missing fixture job')
  return { jobUuid, expectedRevision: row.revision, expectedSnapshotId: row.snapshotId, requestId: randomUUID(), action,
    values: row.suggestion ?? emptyReviewValues(), evidenceIds: ['synthetic-note'], explanation: '', acknowledgedEvidence: true }
}

describe('Loss review application journey on owned fictional PostgreSQL', () => {
  beforeAll(async () => {
    if (process.env.RG410_TEST_DATABASE_URL !== url) throw new Error('Run through loss-review-database.mjs test; normal application DB is forbidden')
    const require = createRequire(new URL('../../../../packages/db/package.json', import.meta.url))
    neonConfig.webSocketConstructor = require('ws')
    neonConfig.wsProxy = () => '127.0.0.1:55451'
    neonConfig.useSecureWebSocket = false; neonConfig.pipelineConnect = false
    pool = new Pool({ connectionString: url }); database = drizzle(pool); boundary.database = database
    await fixtureWrite(tx => tx.insert(users).values([
      { id: admin.id, username: admin.name, passwordHash: 'fictional-test-account-only', role: 'admin' },
      { id: staffId, username: 'Fictional Staff', passwordHash: 'fictional-test-account-only', role: 'staff' },
    ]).onConflictDoNothing())
  })
  beforeEach(async () => {
    boundary.userId = admin.id
    await fixtureWrite(async tx => {
      await tx.delete(auditLog).where(eq(auditLog.entityType, 'loss-review.decision'))
      await tx.delete(lossReviewDecisions); await tx.delete(lossReviewObservations)
      await tx.delete(lossReviewCases); await tx.delete(lossReviewSnapshots)
      await tx.update(users).set({ role: 'admin' }).where(eq(users.id, admin.id))
    })
  })
  afterAll(async () => { boundary.database = null; if (pool) await pool.end() })

  it('imports saved suggestions without confirming, then saves an authenticated human decision and retains its evidence/history', async () => {
    await importPacket()
    const original = await readLossReviewCase(jobUuid, database)
    expect(original).toMatchObject({ revision: 0, decision: null, reviewState: 'Needs review', suggestion: { clientReason: 'Price / budget' } })
    const input = await request(); input.values.reviewerAndDate = 'Forged reviewer / 2000-01-01'
    expect(await saveLossReviewAction(input)).toEqual({ ok: true, revision: 1 })
    const reviewed = await readLossReviewCase(jobUuid, database)
    expect(reviewed).toMatchObject({ revision: 1, reviewState: 'Confirmed', decision: { actorId: admin.id, reviewerName: admin.name, values: { clientReason: 'Price / budget' } } })
    expect(reviewed?.decision?.values.reviewerAndDate).not.toContain('Forged')
    expect(reviewed?.history).toHaveLength(1)
    expect(reviewed?.evidence[0]).toMatchObject({ sourceId: 'synthetic-note', evidenceDate: '2026-12-01' })
  })
  it('denies anonymous, staff and demoted accounts despite the stale admin token', async () => {
    await importPacket(); const input = await request()
    for (const userId of [null, staffId]) {
      boundary.userId = userId
      expect(await saveLossReviewAction(input)).toMatchObject({ ok: false, error: 'Loss review requires an administrator.' })
      await expect(requireLossReviewUser()).rejects.toThrow('administrator')
    }
    boundary.userId = admin.id
    await fixtureWrite(tx => tx.update(users).set({ role: 'staff' }).where(eq(users.id, admin.id)))
    expect(await saveLossReviewAction(input)).toMatchObject({ ok: false })
    expect((await readLossReviewCase(jobUuid, database))?.history).toHaveLength(0)
  })

  it('retains saved Board 6 context through storage without replacing earlier human decisions', async () => {
    await importPacket()
    await fixtureWrite(tx => tx.execute(sql`UPDATE loss_review_observations SET data = data - 'board6' WHERE job_uuid = ${jobUuid}::uuid`))
    expect((await readLossReviewCase(jobUuid, database))?.board6).toBeNull()
    expect(await saveLossReviewAction(await request())).toEqual({ ok: true, revision: 1 })
    const before = await readLossReviewCase(jobUuid, database)
    const board6 = { sourceAsOf: '2026-11-25', tables: [{
      heads: ['Job#', 'Customer', 'Address', 'Value', 'Lost on', 'Admin effort', 'Customer contacts', 'Our contacts', 'Recorded reason / evidence', 'Review step'],
      rows: [['SYN-410', 'Saved Board customer', 'Saved Board address', '$1,234', '24 Nov', '12 d open · 3 notes · rec n/a', 'C 0 / E 1 / S n/a', 'n/a', 'Original source note', 'Source review required']], ids: [['SYN-410']],
    }] }
    await importLossReviewPacket(parseSavedPacket(packet(), { ...mapping, board6 }, { sourceReference: 'Fictional Board 6 packet', coverage: 'Synthetic saved Board 6' }), admin, database)
    const after = await readLossReviewCase(jobUuid, database)
    expect(after?.board6).toEqual({ sourceAsOf: '2026-11-25', cells: ['SYN-410', 'Saved Board customer', 'Saved Board address', '$1,234', '24 Nov', '12 d open · 3 notes · rec n/a', 'C 0 / E 1 / S n/a', 'n/a', 'Original source note', 'Source review required'] })
    expect(after?.legacy).toEqual(before?.legacy)
    expect(after?.decision).toEqual(before?.decision)
    expect(after?.history).toEqual(before?.history)
  })
  it('serializes competing reviews and makes retries idempotent without another audit event', async () => {
    await importPacket()
    const first = await request(), second = { ...first, requestId: randomUUID() }
    const results = await Promise.allSettled([saveLossReviewDecision(first, admin, database), saveLossReviewDecision(second, admin, database)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const winner = results[0].status === 'fulfilled' ? first : second
    expect(await saveLossReviewDecision(winner, admin, database)).toMatchObject({ duplicate: true })
    expect((await readLossReviewCase(jobUuid, database))?.history).toHaveLength(1)
    expect((await database.select().from(auditLog).where(eq(auditLog.entityType, 'loss-review.decision')))).toHaveLength(1)
    await expect(saveLossReviewDecision({ ...winner, action: 'correct', explanation: 'Altered retry' }, admin, database)).rejects.toThrow()
  })
  it('retains legacy decisions on reimport and requires a deliberate correction with history', async () => {
    const legacy = { ...emptyReviewValues(), outcome: 'Lost', clientReason: 'Project cancelled', explanation: 'Existing staff decision', reviewerAndDate: 'Original reviewer / 2026-11-25' }
    await importPacket(packet(legacy))
    const before = await readLossReviewCase(jobUuid, database)
    expect(await saveLossReviewAction(await request())).toMatchObject({ ok: false })
    const unknown = await request('keep_unknown'); unknown.values = { ...emptyReviewValues(), explanation: 'Uncertain' }; unknown.explanation = 'Evidence insufficient'
    expect(await saveLossReviewAction(unknown)).toMatchObject({ ok: false })
    await importPacket(packet({ ...legacy, explanation: 'Divergent external edit' }, 'We chose another supplier because their price was lower.', '2026-12-02'))
    const reimported = await readLossReviewCase(jobUuid, database)
    expect(reimported?.legacy).toEqual(before?.legacy)
    expect(reimported?.legacyConflict).toBe(true)
    const correction = await request('correct'); correction.explanation = 'Reviewed client evidence; supersedes imported entry.'
    expect(await saveLossReviewAction(correction)).toEqual({ ok: true, revision: 1 })
    expect((await readLossReviewCase(jobUuid, database))?.legacy).toEqual(before?.legacy)
    const second = await request('correct'); second.values = { ...emptyReviewValues(), explanation: 'Conflicting evidence; reason uncertain' }; second.explanation = 'Withdraw prior interpretation; keep original history.'
    expect(await saveLossReviewAction(second)).toEqual({ ok: true, revision: 2 })
    const corrected = await readLossReviewCase(jobUuid, database)
    expect(corrected?.history).toHaveLength(2)
    expect(corrected?.history.some(item => item.values.clientReason === 'Price / budget')).toBe(true)
  })
  it('preserves reviewed Unknown when new evidence arrives and rejects a stale snapshot save', async () => {
    await importPacket(packet(emptyReviewValues(), 'Unresolved contradictory statement'))
    const unknown = await request('keep_unknown'); unknown.values = { ...emptyReviewValues(), explanation: 'No reliable explanation yet' }; unknown.explanation = 'Source wording is inconclusive'
    expect(await saveLossReviewAction(unknown)).toEqual({ ok: true, revision: 1 })
    const stale = await request('correct'); stale.explanation = 'An old open form'
    await importPacket(packet(emptyReviewValues(), 'We chose another supplier because their price was lower.', '2026-12-02'))
    expect(await saveLossReviewAction(stale)).toMatchObject({ ok: false })
    const current = await readLossReviewCase(jobUuid, database)
    expect(current).toMatchObject({ reviewState: 'Reviewed — Unknown', needsRereview: true, decision: { values: { clientReason: 'Unknown' } } })
    expect((await readLossReviewCases(database))).toHaveLength(1)
  })
  it('rolls the decision and revision back if the audit insert fails', async () => {
    await importPacket()
    await fixtureWrite(tx => tx.execute(sql`ALTER TABLE audit_log ADD CONSTRAINT rg410_audit_failure CHECK (entity_type IS DISTINCT FROM 'loss-review.decision')`))
    try {
      expect(await saveLossReviewAction(await request())).toMatchObject({ ok: false })
      expect((await readLossReviewCase(jobUuid, database))).toMatchObject({ revision: 0, decision: null, history: [] })
    } finally {
      await fixtureWrite(tx => tx.execute(sql`ALTER TABLE audit_log DROP CONSTRAINT rg410_audit_failure`))
    }
  })
})
