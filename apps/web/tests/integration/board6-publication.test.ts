import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { Pool, neonConfig } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-serverless'
import { eq, sql } from 'drizzle-orm'
import { auditLog, settings, users } from '@rgtools/db/schema'
import { lossReviewCases, lossReviewDecisions, lossReviewObservations, lossReviewSnapshots } from '@rgtools/db/schema-loss-review'

const boundary = vi.hoisted(() => ({ database: null as unknown, userId: null as string | null }))
vi.mock('@/lib/db', () => ({ get db() { return boundary.database } }))
vi.mock('@/lib/auth', () => ({ auth: async () => boundary.userId ? { user: { id: boundary.userId, role: 'admin' } } : null }))
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), cache: <T,>(fn: T) => fn }))
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }))

import { POST } from '@/app/api/kanban/publish/route'
import { BOARD6_PUBLICATION_ENTITY, BOARD6_PUBLICATION_SETTING } from '@/modules/kanban/board6-publication'
import { board6Fixture } from '@/modules/kanban/__tests__/board6-fixture'
import { publicationFixture } from '@/modules/kanban/__tests__/publication-fixture'
import { PUBLICATION_ENTITY, PUBLICATION_SETTING, parsePublication } from '@/modules/kanban/publication'
import { publishWorkOrders, readLatestPublication } from '@/modules/kanban/publication-store'
import { readLatestBoard6PublicationMeta } from '@/modules/loss-review/kanban-store'
import { importLossReviewPacket, readLossReviewCase, readLossReviewCases } from '@/modules/loss-review/repository'
import { parseSavedPacket } from '@/modules/loss-review/adapter'
import { currentLossReviewPublicationVersion, saveLossReviewAction } from '@/modules/loss-review/actions'
import { emptyReviewValues, type SaveDecisionInput } from '@/modules/loss-review/domain'

const url = 'postgresql://rg410@127.0.0.1:55450/rg410_loss_review?sslmode=disable'
const admin = { id: '41100000-0000-4000-8000-000000000081', name: 'Fictional RG411 Admin' }
const staffId = '41100000-0000-4000-8000-000000000082'
const secret = 'fictional-rg411-integration-publisher-secret'
const jobUuid = '41100000-0000-4000-8000-000000000010'
let pool: Pool, database: ReturnType<typeof drizzle>
type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0]
async function fixtureWrite(work: (tx: Transaction) => Promise<unknown>) {
  const sentinel = process.env.RG410_TEST_DATABASE_SENTINEL
  if (process.env.RG410_TEST_DATABASE_URL !== url || !sentinel || !/^[a-f0-9]{64}$/.test(sentinel)) throw new Error('Owned RG410 loopback fixture required')
  return database.transaction(async tx => {
    const proof = await tx.execute(sql`SELECT current_database() AS database, current_user AS role, host(inet_server_addr()) AS host, inet_server_port() AS port, sentinel FROM rgtools_e2e.database_sentinel WHERE id=1`)
    const row = proof.rows[0]
    if (row?.database !== 'rg410_loss_review' || row.role !== 'rg410' || row.host !== '127.0.0.1' || row.port !== 55450 || row.sentinel !== sentinel) throw new Error('Refusing fixture mutation: wrong database identity/sentinel')
    return work(tx)
  })
}
async function reset() {
  await fixtureWrite(async tx => {
    await tx.delete(auditLog).where(eq(auditLog.entityType, BOARD6_PUBLICATION_ENTITY))
    await tx.delete(auditLog).where(eq(auditLog.entityType, 'loss-review.decision'))
    await tx.delete(auditLog).where(eq(auditLog.entityType, PUBLICATION_ENTITY))
    await tx.delete(settings).where(eq(settings.key, BOARD6_PUBLICATION_SETTING))
    await tx.delete(settings).where(eq(settings.key, PUBLICATION_SETTING))
    await tx.delete(lossReviewDecisions); await tx.delete(lossReviewObservations)
    await tx.delete(lossReviewCases); await tx.delete(lossReviewSnapshots)
  })
}
const deliver = (value: unknown, token = secret) => POST(new Request('https://fixture.invalid/api/kanban/publish', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(value),
}))
async function confirmInput(): Promise<SaveDecisionInput> {
  const row = await readLossReviewCase(jobUuid, database)
  if (!row?.suggestion) throw new Error('Expected unreviewed supported suggestion')
  return { jobUuid, expectedRevision: row.revision, expectedSnapshotId: row.snapshotId, requestId: randomUUID(), action: 'confirm',
    values: row.suggestion, evidenceIds: ['fictional-feed-note'], explanation: '', acknowledgedEvidence: true }
}
function nextPublication(minute = 2) {
  return { ...board6Fixture(), publicationId: randomUUID(), sourceAsOf: `2026-12-01T00:${String(minute).padStart(2, '0')}:00.000Z`, generatedAt: `2026-12-01T00:${String(minute + 1).padStart(2, '0')}:00.000Z` }
}

describe('Kanban Board 6 authenticated receiver to protected reviews on owned PostgreSQL', () => {
  beforeAll(async () => {
    if (process.env.RG410_TEST_DATABASE_URL !== url) throw new Error('Use the owned loss-review fixture; normal DB forbidden')
    const require = createRequire(new URL('../../../../packages/db/package.json', import.meta.url))
    neonConfig.webSocketConstructor = require('ws'); neonConfig.wsProxy = () => '127.0.0.1:55451'
    neonConfig.useSecureWebSocket = false; neonConfig.pipelineConnect = false
    pool = new Pool({ connectionString: url }); database = drizzle(pool); boundary.database = database
    vi.stubEnv('KANBAN_PUBLISH_SECRET', secret); vi.stubEnv('KANBAN_BOT_WEBHOOK_SECRET', 'fictional-distinct-trigger')
    await fixtureWrite(tx => tx.insert(users).values([
      { id: admin.id, username: admin.name, passwordHash: 'fictional-only', role: 'admin' },
      { id: staffId, username: 'Fictional RG411 Staff', passwordHash: 'fictional-only', role: 'staff' },
    ]).onConflictDoNothing())
  })
  beforeEach(async () => { boundary.userId = admin.id; await reset() })
  afterAll(async () => {
    if (database) await reset()
    boundary.database = null; vi.unstubAllEnvs(); if (pool) await pool.end()
  })

  it('publishes through the real receiver without inventing a human reviewer/importer', async () => {
    const result = await deliver(board6Fixture())
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({ outcome: 'published', publicationId: '41100000-0000-4000-8000-000000000001', duplicate: false })
    expect(await readLatestBoard6PublicationMeta(database)).toMatchObject({ caseCount: 1, displayCount: 1, boardDate: '2026-12-01' })
    const row = await readLossReviewCase(jobUuid, database)
    expect(row).toMatchObject({ sourceKind: 'kanban-bot', inLatestPublication: true, decision: null, history: [], suggestion: { clientReason: 'Price / budget' }, board6: { cells: ['SYN-411', 'Fictional feed customer', 'Fictional feed address', '$4,110', '30 Nov', '4 d open · 2 notes · rec n/a', 'C 0 / E 1 / S n/a', 'C 1 / E 2 / S n/a', 'Recorded note — authority unverified', 'Review source'] } })
    const snapshots = await database.select({ importedBy: lossReviewSnapshots.importedBy, sourceKind: lossReviewSnapshots.sourceKind }).from(lossReviewSnapshots)
    expect(snapshots).toEqual([{ importedBy: null, sourceKind: 'kanban-bot' }])
    expect(await currentLossReviewPublicationVersion()).toBe('41100000-0000-4000-8000-000000000001')
    boundary.userId = staffId; await expect(currentLossReviewPublicationVersion()).rejects.toThrow('administrator')
  })
  it('deduplicates retries and preserves Work Orders snapshots and cross-board identity guards', async () => {
    const work = parsePublication(publicationFixture())
    await publishWorkOrders(work, database)
    const workBefore = await readLatestPublication(database)
    expect((await deliver(board6Fixture())).status).toBe(200)
    const retry = await deliver(board6Fixture()); expect(retry.status).toBe(200)
    expect(await retry.json()).toMatchObject({ duplicate: true })
    expect((await database.select().from(auditLog).where(eq(auditLog.entityType, BOARD6_PUBLICATION_ENTITY)))).toHaveLength(1)
    expect((await deliver({ ...nextPublication(), publicationId: work.publicationId })).status).toBe(409)
    expect(await readLatestPublication(database)).toEqual(workBefore)
  })
  it('preserves human decisions and baseline when source evidence changes, and rejects an old open form', async () => {
    await deliver(board6Fixture()); const input = await confirmInput()
    expect(await saveLossReviewAction(input)).toEqual({ ok: true, revision: 1 })
    const before = await readLossReviewCase(jobUuid, database)
    const changed = nextPublication()
    changed.cases[0].board6[3] = '$5,000'; changed.cases[0].evidence[0].text = 'We chose another supplier.'
    expect((await deliver(changed)).status).toBe(200)
    const after = await readLossReviewCase(jobUuid, database)
    expect(after?.decision).toEqual(before?.decision); expect(after?.history).toEqual(before?.history)
    expect(after?.legacy).toEqual(before?.legacy); expect(after?.legacyConflict).toBe(false)
    expect(after?.needsRereview).toBe(true); expect(after?.suggestion?.clientReason).toBe('Chose another supplier')
    expect(await saveLossReviewAction({ ...input, requestId: randomUUID() })).toMatchObject({ ok: false })
  })
  it('advances freshness for unchanged source without reopening a human review', async () => {
    await deliver(board6Fixture()); await saveLossReviewAction(await confirmInput())
    const next = nextPublication()
    const result = await deliver(next); expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({ outcome: 'no_change' })
    expect(await currentLossReviewPublicationVersion()).toBe(next.publicationId)
    expect((await readLossReviewCase(jobUuid, database))).toMatchObject({ reviewState: 'Confirmed', needsRereview: false, revision: 1 })
    const nextBoardDate = { ...nextPublication(4), boardDate: '2026-12-02', sourceAsOf: '2026-12-01T18:00:00.000Z', generatedAt: '2026-12-01T18:01:00.000Z' }
    expect((await deliver(nextBoardDate)).status).toBe(200)
    expect((await readLossReviewCase(jobUuid, database))).toMatchObject({ needsRereview: false, revision: 1 })
  })
  it('retains preexisting imported staff values, attribution and next-check when Kanban becomes the source', async () => {
    const legacy = { ...emptyReviewValues(), outcome: 'On hold', nextCheck: '2026-12-10',
      explanation: 'Staff recorded project delay', evidenceBasis: 'Staff-relayed',
      reviewerAndDate: 'Original staff member / 2026-11-20', sourceAndDate: 'Original saved client note / 2026-11-20' }
    const raw = { schema_version: 1, source_as_of: '2026-11-30', send_enabled: false, live_changes_enabled: false,
      reminders: 'On hold', queued_messages: [], rows: [{ jobNumber: 'SYN-411', confirmed: legacy,
        suggestion: { outcome: 'Unknown' }, evidence: [], uncertainty: ['Fictional preexisting staff entry'] }] }
    await importLossReviewPacket(parseSavedPacket(raw, { cases: [{ uuid: jobUuid, job_number: 'SYN-411' }] },
      { sourceReference: 'Fictional earlier saved packet', coverage: 'Fictional retained staff entry' }), admin, database)
    const before = await readLossReviewCase(jobUuid, database)
    expect(before?.sourceKind).toBe('manual-import')
    expect((await deliver(board6Fixture())).status).toBe(200)
    const after = await readLossReviewCase(jobUuid, database)
    expect(after?.legacy).toEqual(before?.legacy)
    expect(after?.legacy).toMatchObject({ nextCheck: '2026-12-10', reviewerAndDate: 'Original staff member / 2026-11-20' })
    expect(after).toMatchObject({ sourceKind: 'kanban-bot', decision: null, history: [], legacyConflict: false,
      reviewState: 'Existing entry needs reconciliation', suggestion: { clientReason: 'Price / budget' } })
  })
  it('retains review history outside a newer complete feed instead of deleting missing jobs', async () => {
    await deliver(board6Fixture()); await saveLossReviewAction(await confirmInput())
    expect((await deliver({ ...nextPublication(), cases: [] })).status).toBe(200)
    const rows = await readLossReviewCases(database)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ inLatestPublication: false, revision: 1, decision: { values: { clientReason: 'Price / budget' } } })
    expect(rows[0].history).toHaveLength(1)
    expect(await readLatestBoard6PublicationMeta(database)).toMatchObject({ caseCount: 0, displayCount: 0 })
  })
  it('retains unresolved imported staff conflicts through Kanban and keeps explicit reconciliation resolved', async () => {
    const originalLegacy = { ...emptyReviewValues(), outcome: 'Lost', clientReason: 'Project cancelled',
      explanation: 'Original recorded decision', reviewerAndDate: 'Original staff / 2026-11-20' }
    const incomingLegacy = { ...originalLegacy, clientReason: 'Requirements changed / DIY',
      explanation: 'Later staff entry awaiting reconciliation', reviewerAndDate: 'Later staff / 2026-11-29', nextCheck: '2026-12-10' }
    for (const [legacy, day] of [[originalLegacy, '2026-11-28'], [incomingLegacy, '2026-11-30']] as const) {
      const raw = { schema_version: 1, source_as_of: day, send_enabled: false, live_changes_enabled: false,
        reminders: 'On hold', queued_messages: [], rows: [{ jobNumber: 'SYN-411', confirmed: legacy,
          suggestion: { outcome: 'Unknown' }, evidence: [], uncertainty: ['Fictional staff conflict'] }] }
      await importLossReviewPacket(parseSavedPacket(raw, { cases: [{ uuid: jobUuid, job_number: 'SYN-411' }] },
        { sourceReference: `Fictional saved packet ${day}`, coverage: 'Fictional retained staff conflict' }), admin, database)
    }
    const before = await readLossReviewCase(jobUuid, database)
    expect(before?.legacyConflict).toBe(true)
    expect((await deliver(board6Fixture())).status).toBe(200)
    const after = await readLossReviewCase(jobUuid, database)
    expect(after).toMatchObject({ legacy: originalLegacy, incomingLegacy, legacyConflict: true,
      reviewState: 'Existing entry needs reconciliation', decision: null })
    const input = await confirmInput()
    expect(await saveLossReviewAction(input)).toMatchObject({ ok: false })
    const correction = { ...input, requestId: randomUUID(), action: 'correct' as const,
      explanation: 'Compared both saved staff entries and reviewed the supplied client evidence.' }
    expect(await saveLossReviewAction(correction)).toEqual({ ok: true, revision: 1 })
    expect((await readLossReviewCase(jobUuid, database))?.legacyConflict).toBe(false)
    expect((await deliver(nextPublication())).status).toBe(200)
    const reconciled = await readLossReviewCase(jobUuid, database)
    expect(reconciled).toMatchObject({ legacy: originalLegacy, incomingLegacy, legacyConflict: false,
      needsRereview: false, revision: 1, decision: { values: { clientReason: 'Price / budget' } } })
    expect(reconciled?.history).toHaveLength(1)
  })
  it('rejects invalid, stale and equal-timing conflicting source while keeping the last good snapshot', async () => {
    await deliver(nextPublication())
    const before = await readLatestBoard6PublicationMeta(database)
    expect((await deliver(board6Fixture())).status).toBe(409)
    const conflict = nextPublication(); conflict.cases[0].board6[3] = '$999'
    expect((await deliver(conflict)).status).toBe(409)
    expect((await deliver({ ...nextPublication(4), complete: false })).status).toBe(400)
    expect((await deliver(nextPublication(5), 'wrong')).status).toBe(401)
    expect(await readLatestBoard6PublicationMeta(database)).toEqual(before)
  })
  it('rolls all source storage back when its publication audit fails', async () => {
    await deliver(board6Fixture()); const before = await readLatestBoard6PublicationMeta(database)
    const next = nextPublication()
    await fixtureWrite(tx => tx.execute(sql.raw(`ALTER TABLE audit_log ADD CONSTRAINT rg411_audit_failure CHECK (id <> '${next.publicationId}'::uuid)`)))
    try {
      expect((await deliver(next)).status).toBe(503)
      expect(await readLatestBoard6PublicationMeta(database)).toEqual(before)
      expect((await database.select().from(lossReviewSnapshots))).toHaveLength(1)
    } finally {
      await fixtureWrite(tx => tx.execute(sql`ALTER TABLE audit_log DROP CONSTRAINT rg411_audit_failure`))
    }
  })
  it('serializes competing source publications and enforces bot provenance in the database', async () => {
    const a = board6Fixture(), b = { ...structuredClone(a), publicationId: randomUUID() }; b.cases[0].board6[3] = '$99'
    const results = await Promise.all([deliver(a), deliver(b)])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    expect((await readLossReviewCases(database))).toHaveLength(1)
    await expect(fixtureWrite(tx => tx.execute(sql`UPDATE loss_review_snapshots SET source_kind='manual-import'`))).rejects.toThrow()
    expect((await database.select().from(lossReviewSnapshots))).toHaveLength(1)
  })
})
