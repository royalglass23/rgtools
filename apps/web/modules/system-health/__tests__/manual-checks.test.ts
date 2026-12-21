import { describe, it, expect, vi } from 'vitest'
const { selectDistinctOn, orderBy } = vi.hoisted(() => ({ selectDistinctOn: vi.fn(), orderBy: vi.fn() }))
vi.mock('@/lib/db', () => ({ db: { selectDistinctOn } }))
vi.mock('../dependency-checks', () => ({ runDependencyChecks: vi.fn() }))
vi.mock('../independent-checks', () => ({ INDEPENDENT_CHECK_IDS: ['rgtools'], runIndependentCheck: vi.fn() }))
import type { Workflow } from '../workflows'
import { runManualChecks, isManualTarget, readManualChecks } from '../manual-checks'

describe('manual checks', () => {
  it('runs selected dependency probes and persists their actual failure', async () => {
    const save = vi.fn()
    const probe = vi.fn(async (_deps: unknown, selected?: Workflow, results?: Array<{ workflow: Workflow; passed: boolean | null }>) => {
      expect(selected).toBe('neon')
      results!.push({ workflow: 'neon', passed: false })
      return '00000000-0000-4000-8000-000000000001' as const
    })
    await runManualChecks('admin', 'neon', { probe, save, independent: vi.fn() })
    expect(save).toHaveBeenCalledExactlyOnceWith({ workflow: 'neon', result: 'Failing', checkedAt: expect.any(Date) })
  })
  it('does not claim a workflow is healthy without running it', async () => {
    const save = vi.fn()
    await runManualChecks('admin', 'work-orders-publication', { probe: vi.fn(), save, independent: vi.fn() })
    expect(save.mock.calls[0][0].result).toBe('Needs real workflow test')
  })
  it('checks only the selected independent endpoint and reports unavailable evidence', async () => {
    const save = vi.fn()
    const probe = vi.fn()
    const independent = vi.fn().mockResolvedValue({ result: 'unverified', detail: 'Not configured' })
    await runManualChecks('admin', 'independent:rgtools', { probe, save, independent })
    expect(probe).not.toHaveBeenCalled()
    expect(independent).toHaveBeenCalledExactlyOnceWith('rgtools')
    expect(save.mock.calls[0][0].result).toBe('Check unavailable')
    expect(isManualTarget('arbitrary-url')).toBe(false)
  })
})

it('reads the newest result per target without a global history limit', async () => {
  const oldTime = new Date('2026-01-01T00:00:00Z')
  const rows = [
    { detail: { workflow: 'neon', result: 'Checks passed' }, createdAt: oldTime },
    { detail: { workflow: 'cloudflare', result: 'Failing' }, createdAt: new Date() },
  ]
  // The query returns each target's newest row even after arbitrary other history.
  orderBy.mockResolvedValue(rows)
  selectDistinctOn.mockReturnValue({ from: () => ({ where: () => ({ orderBy }) }) })
  const result = await readManualChecks()
  expect(selectDistinctOn).toHaveBeenCalledOnce()
  expect(orderBy).toHaveBeenCalledWith(expect.anything(), expect.anything())
  expect(result.find((item) => item.workflow === 'neon')?.checkedAt).toEqual(oldTime)
})
