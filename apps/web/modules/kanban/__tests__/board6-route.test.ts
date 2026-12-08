import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const stores = vi.hoisted(() => ({ board6: vi.fn(), workOrders: vi.fn(), record: vi.fn() }))
vi.mock('@/modules/loss-review/kanban-store', () => ({ publishBoard6Publication: stores.board6 }))
vi.mock('../publication-store', () => ({ publishWorkOrders: stores.workOrders }))
vi.mock('@/modules/system-health/events', () => ({ recordWorkflowEvent: stores.record }))
import { POST } from '@/app/api/kanban/publish/route'
import { board6Fixture } from './board6-fixture'
import { publicationFixture } from './publication-fixture'

const secret = 'fictional-rg411-publisher-secret-32-characters'
const request = (value: unknown, token = secret) => new Request('https://fixture.invalid/api/kanban/publish', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(value),
})
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('KANBAN_PUBLISH_SECRET', secret)
  vi.stubEnv('KANBAN_BOT_WEBHOOK_SECRET', 'fictional-distinct-webhook-secret')
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-01T00:02:00.000Z'))
  stores.board6.mockResolvedValue({ outcome: 'published', publicationId: board6Fixture().publicationId, duplicate: false })
  stores.workOrders.mockResolvedValue({ outcome: 'published', publicationId: publicationFixture().publicationId, duplicate: false })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

describe('shared authenticated publisher Board 6 dispatch', () => {
  it('accepts a complete Board 6 publication through the existing authenticated channel', async () => {
    const result = await POST(request(board6Fixture()))
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ outcome: 'published', publicationId: '41100000-0000-4000-8000-000000000001', duplicate: false })
    expect(stores.workOrders).not.toHaveBeenCalled()
    expect(stores.record).not.toHaveBeenCalled()
  })
  it('preserves Work Orders version 1 behavior and does not dispatch it to Board 6 storage', async () => {
    expect((await POST(request(publicationFixture()))).status).toBe(200)
    expect(stores.board6).not.toHaveBeenCalled()
  })
  it('denies publisher access or partial/malformed Board 6 before any storage', async () => {
    expect((await POST(request(board6Fixture(), 'wrong'))).status).toBe(401)
    expect((await POST(request({ ...board6Fixture(), complete: false }))).status).toBe(400)
    expect((await POST(request({ ...board6Fixture(), cases: [{ ...board6Fixture().cases[0], board6: ['incomplete'] }] }))).status).toBe(400)
    expect(stores.board6).not.toHaveBeenCalled(); expect(stores.workOrders).not.toHaveBeenCalled()
  })
  it.each(['stale', 'ambiguous', 'conflict'])('returns a conflict acknowledgement for %s without exposing private details', async outcome => {
    stores.board6.mockResolvedValue({ outcome, publicationId: board6Fixture().publicationId, duplicate: false })
    expect((await POST(request(board6Fixture()))).status).toBe(409)
  })
  it('returns safe storage failures and keeps the publisher secret out of responses', async () => {
    stores.board6.mockRejectedValue(new Error('private source and database details'))
    const result = await POST(request(board6Fixture()))
    expect(result.status).toBe(503)
    const text = await result.text(); expect(text).not.toContain('private'); expect(text).not.toContain(secret)
  })
})
