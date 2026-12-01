import { beforeEach, describe, expect, it, vi } from 'vitest'
const session = vi.hoisted(() => ({ currentUser: vi.fn() }))
vi.mock('@/lib/dashboard-access', () => ({ getDashboardUser: session.currentUser }))
import { canReviewLosses, requireLossReviewUser } from '../permissions'
import { LossReviewError } from '../domain'

beforeEach(() => vi.clearAllMocks())

describe('Loss review access', () => {
  it('reserves the initial review screen and writes for current administrators', () => {
    expect(canReviewLosses(null)).toBe(false)
    expect(canReviewLosses({ role: 'staff' })).toBe(false)
    expect(canReviewLosses({ role: 'admin' })).toBe(true)
  })
  it.each([null, { id: 'staff', username: 'Staff', role: 'staff' }])('rejects unavailable or non-admin stored accounts before a review', async user => {
    session.currentUser.mockResolvedValue(user)
    await expect(requireLossReviewUser()).rejects.toBeInstanceOf(LossReviewError)
  })
  it('uses the current stored account for the reviewer identity', async () => {
    session.currentUser.mockResolvedValue({ id: 'admin', username: 'Current reviewer', role: 'admin' })
    expect(await requireLossReviewUser()).toEqual({ id: 'admin', username: 'Current reviewer', role: 'admin' })
  })
})
