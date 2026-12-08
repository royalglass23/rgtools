// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ db: {} }))
import { consumeOpsLaunch, lookupOpsStaffName, resolveOpsActor } from '../store'

const staffUuid = '22222222-2222-4222-8222-222222222222'
const userId = '33333333-3333-4333-8333-333333333333'
const replayId = '55555555-5555-4555-8555-555555555555'

describe('existing staff authorization and one-use launches', () => {
  it('uses only the matching ServiceM8 profile to construct the staff name', async () => {
    const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ uuid: staffUuid, first: ' Alex ', last: ' Smith ' }) })
    expect(await lookupOpsStaffName(staffUuid, request)).toBe('Alex Smith')
    expect(request).toHaveBeenCalledWith(`/staff/${staffUuid}.json`, { redirect: 'error' })
    request.mockResolvedValue({ ok: true, json: async () => ({ uuid: userId, first: 'Someone', last: 'Else' }) })
    expect(await lookupOpsStaffName(staffUuid, request)).toBeNull()
    request.mockRejectedValue(new Error('Unavailable'))
    expect(await lookupOpsStaffName(staffUuid, request)).toBeNull()
  })
  it('rechecks the current stored role on every lookup and never provisions a user', async () => {
    const rows: Array<Record<string, unknown>> = [{ id: userId, name: 'Fictional reviewer', staffUuid, role: 'admin' }]
    const limit = vi.fn(async () => rows)
    const database = { select: vi.fn(() => ({ from: () => ({ where: () => ({ limit }) }) })) }
    expect(await resolveOpsActor(staffUuid, database as never)).toEqual(rows[0])
    rows[0].role = 'staff'
    expect(await resolveOpsActor(staffUuid, database as never)).toEqual(rows[0])
    rows.length = 0
    expect(await resolveOpsActor(staffUuid, database as never)).toBeNull()
    expect(database.select).toHaveBeenCalledTimes(3)
    expect(limit).toHaveBeenCalledWith(1)
  })
  it('rejects invalid staff identifiers before a database read', async () => {
    const database = { select: vi.fn() }
    expect(await resolveOpsActor('invalid', database as never)).toBeNull()
    expect(database.select).not.toHaveBeenCalled()
  })
  it('consumes via a unique audit ID and records only minimal actor metadata', async () => {
    const ids = new Set<string>()
    const inserted: Array<Record<string, unknown>> = []
    const onConflict = vi.fn()
    const database = { insert: vi.fn(() => ({ values: (record: Record<string, unknown>) => {
      inserted.push(record)
      return { onConflictDoNothing: (target: unknown) => {
        onConflict(target)
        return { returning: async () => { if (ids.has(record.id as string)) return []; ids.add(record.id as string); return [{ id: record.id }] } }
      } }
    } })) }
    const actor = { id: userId, name: 'Fictional reviewer', staffUuid, role: 'admin' as const }
    expect(await consumeOpsLaunch(replayId, actor, database as never)).toBe(true)
    expect(await consumeOpsLaunch(replayId, actor, database as never)).toBe(false)
    expect(inserted[0]).toEqual({ id: replayId, actorId: userId, entityType: 'ops-dashboard.launch', action: 'ops-dashboard.launch.accepted', detail: { version: 1, staffUuid } })
    expect(onConflict).toHaveBeenCalledTimes(2)
  })
})
