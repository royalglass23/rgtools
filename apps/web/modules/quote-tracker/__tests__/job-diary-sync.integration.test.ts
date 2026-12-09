// @vitest-environment node

import { asc, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { quotes, quoteEvents, quoteDiaryNotes, quoteDiaryRevisions, quoteEngagement } from '@rgtools/db/schema'
import { db } from '@/lib/db'
import type { ServiceM8FetchRequest } from '@/lib/servicem8/client'
import { syncQuoteJobDiary } from '../job-diary-sync'

vi.mock('@/lib/db', async () => {
  const value = process.env.RG421_TEST_DATABASE_URL
  if (!value) return { db: undefined }
  const url = new URL(value)
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/rg421_quote_diary' || url.username !== 'rg421') {
    throw new Error('RG-421 requires its dedicated local quote diary database.')
  }
  const { Pool, neonConfig } = await import('@neondatabase/serverless')
  const { drizzle } = await import('drizzle-orm/neon-serverless')
  const port = process.env.RG421_TEST_BRIDGE_PORT ?? '55443'
  if (!/^\d{4,5}$/.test(port)) throw new Error('RG-421 requires a local PostgreSQL bridge port.')
  neonConfig.webSocketConstructor = globalThis.WebSocket
  neonConfig.wsProxy = () => `127.0.0.1:${port}`
  neonConfig.useSecureWebSocket = false
  neonConfig.pipelineConnect = false
  const pool = new Pool({ connectionString: value })
  afterAll(() => pool.end())
  return { db: drizzle(pool) }
})

const day = 86400_000
const start = new Date('2026-12-10T00:00:00Z')
const at = (milliseconds: number) => new Date(start.getTime() + milliseconds)

describe.skipIf(!process.env.RG421_TEST_DATABASE_URL)('scheduled quote diary delivery', () => {
  it('collects and delivers changes to the matching job, recovering a lost POST response without repeating it', async () => {
    const proof = await db.execute<{ db_name: string; sentinel: string }>(sql`
      select current_database() as db_name, (select value from rg421_test_sentinel) as sentinel`)
    expect(proof.rows[0]).toEqual({ db_name: 'rg421_quote_diary', sentinel: 'fictional-quote-diary-fixture' })
    const activeId = crypto.randomUUID()
    const deadId = crypto.randomUUID()
    const historicalId = crypto.randomUUID()
    const jobs = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
    const ids = [activeId, deadId, historicalId]
    const revision = [at(0), at(-day), at(-4 * day)]
    const records = new Map<string, { uuid: string; related_object: string; related_object_uuid: string; note: string }>()
    let loseResponse = true
    const request = vi.fn<ServiceM8FetchRequest>(async (path, init) => {
      if (path === '/note.json') {
        expect(init?.method).toBe('POST')
        const note = JSON.parse(String(init?.body))
        expect(records.has(note.uuid)).toBe(false)
        records.set(note.uuid, note)
        if (loseResponse && note.related_object_uuid === jobs[0]) {
          loseResponse = false
          throw new Error('Mock connection lost after commit')
        }
        return { ok: true, status: 200, headers: new Headers({ 'x-record-uuid': note.uuid }), json: async () => ({}) }
      }
      const existing = records.get(path.split('/').at(-1)!.replace('.json', ''))
      return { ok: Boolean(existing), status: existing ? 200 : 404, json: async () => existing }
    })

    try {
      await db.insert(quotes).values(ids.map((id, index) => ({
        id, servicem8Uuid: jobs[index], clientName: 'Fictional RG-421 fixture',
        pdfStorageKey: `fixture/${id}.pdf`, createdAt: revision[index],
      })))
      for (const [index, id] of ids.entries()) {
        await db.update(quoteDiaryRevisions).set({ revisionAt: revision[index] }).where(eq(quoteDiaryRevisions.quoteId, id))
      }
      const [activeRevision] = await db.select().from(quoteDiaryRevisions).where(eq(quoteDiaryRevisions.quoteId, activeId))
      await db.insert(quoteEngagement).values({ quoteId: activeId, forwardingSuspected: true })
      const events: (Pick<typeof quoteEvents.$inferInsert, 'quoteId' | 'eventType' | 'scrollDepth' | 'durationMs' | 'pageNumber'> & { createdAt: Date })[] = [
        { quoteId: activeId, eventType: 'open', createdAt: at(1_000) },
        { quoteId: activeId, eventType: 'page_view', createdAt: at(2_000), pageNumber: 1, durationMs: 12_000 },
        { quoteId: activeId, eventType: 'scroll', createdAt: at(3_000), scrollDepth: 40 },
        { quoteId: activeId, eventType: 'page_view', createdAt: at(4_000), pageNumber: 2, durationMs: 21_000 },
        { quoteId: activeId, eventType: 'close', createdAt: at(5_000), durationMs: 33_000 },
        { quoteId: activeId, eventType: 'open', createdAt: at(6_000) },
        { quoteId: activeId, eventType: 'open', createdAt: at(7_000) },
        { quoteId: activeId, eventType: 'open', createdAt: at(8_000) },
      ]
      await db.insert(quoteEvents).values(events.map(event => ({
        ...event, deviceType: 'desktop', ipHash: event.createdAt >= at(7_000) ? 'fixture-other' : 'fixture', sessionId: crypto.randomUUID(),
        pdfRevisionFingerprint: activeRevision.pdfFingerprint,
      })))

      const scope = { jobUuid: jobs[0] }
      const first = await syncQuoteJobDiary(start, scope, { request, now: at(3 * day) })
      expect(first).toEqual({ queued: 5, delivered: 0, failed: 1 })
      expect(await syncQuoteJobDiary(start, { allJobs: true }, { request, now: at(3 * day) }))
        .toEqual({ queued: 1, delivered: 1, failed: 0 })
      // Simulate a pending note from another scope. The pilot must leave it queued.
      await db.update(quoteDiaryNotes).set({ deliveredAt: null }).where(eq(quoteDiaryNotes.quoteId, deadId))
      const pending = await db.select().from(quoteDiaryNotes).where(eq(quoteDiaryNotes.quoteId, activeId))
      expect(pending.every(note => note.deliveredAt === null)).toBe(true)
      await Promise.all([1, 2].map(() => syncQuoteJobDiary(start, scope, { request, now: at(3 * day + 31 * 60_000) })))
      const rows = Array.from(records.values())
      expect(rows.filter(note => note.related_object_uuid === jobs[0]).map(note => note.note.split('\n')[0])).toEqual([
        'RGTools Quote Tracker · First open', 'RGTools Quote Tracker · Cold', 'RGTools Quote Tracker · Warm', 'RGTools Quote Tracker · Hot',
        'RGTools Quote Tracker · Suspected forwarding',
      ])
      expect(rows.find(note => note.note.includes('· Warm'))?.note).toContain('Pages viewed (active time): p1 12s.')
      expect(rows.find(note => note.note.includes('· Hot'))?.note).toContain('Pages viewed (active time): p1 12s, p2 21s.')
      expect(rows.find(note => note.related_object_uuid === jobs[1])?.note).toContain('still unopened three days')
      expect(rows.some(note => note.related_object_uuid === jobs[2])).toBe(false)
      expect(await syncQuoteJobDiary(start, scope, { request, now: at(3 * day + 32 * 60_000) })).toEqual({ queued: 0, delivered: 0, failed: 0 })
      const [unrelated] = await db.select().from(quoteDiaryNotes).where(eq(quoteDiaryNotes.quoteId, deadId))
      expect(unrelated.deliveredAt).toBeNull()

      // Two revisions separated by a replacement between polls remain independently scannable.
      await db.update(quotes).set({ pdfStorageKey: 'fixture/replacement.pdf' }).where(eq(quotes.id, activeId))
      const revisions = await db.select().from(quoteDiaryRevisions).where(eq(quoteDiaryRevisions.quoteId, activeId)).orderBy(asc(quoteDiaryRevisions.revisionAt))
      expect(revisions).toHaveLength(2)
      expect(revisions[0].endedAt).toEqual(revisions[1].revisionAt)
      expect(revisions[1].endedAt).toBeNull()
    } finally {
      await db.delete(quotes).where(inArray(quotes.id, ids))
    }
  })
})
