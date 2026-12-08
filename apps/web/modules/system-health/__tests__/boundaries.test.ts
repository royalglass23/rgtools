import { afterEach, describe, expect, it, vi } from 'vitest'

const { auth, execute, select, insert } = vi.hoisted(() => ({
  auth: vi.fn(), execute: vi.fn(), select: vi.fn(), insert: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({ auth }))
vi.mock('@/lib/db', () => ({ db: { execute, insert, select } }))
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(path) } }))

import { GET } from '@/app/api/system-health/ready/route'
import { requireSystemHealthAdmin } from '../access'
import { checkHealthDependencies, recordHealthIssue, resolveHealthIssue } from '../actions'
import { recordWorkflowEvent } from '../events'

const adminId = '00000000-0000-4000-8000-000000000001'
const secret = 'fictional-check-secret-'.repeat(3)
const readiness = (token = secret) => GET(new Request('http://localhost/api/system-health/ready', {
  headers: { Authorization: `Bearer ${token}` },
}))
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('System Health access and persistence boundaries', () => {
  it('does not run a production dependency probe for staff or from a preview', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    vi.stubEnv('VERCEL_ENV', 'production')
    auth.mockResolvedValueOnce({ user: { id: adminId, role: 'staff' } })
    await expect(checkHealthDependencies()).rejects.toThrow('/?denied=system-health')
    vi.stubEnv('VERCEL_ENV', 'preview')
    auth.mockResolvedValueOnce({ user: { id: adminId, role: 'admin' } })
    select.mockReturnValue({ from: () => ({ where: () => ({ limit: async () => [{ role: 'admin' }] }) }) })
    await expect(checkHealthDependencies()).rejects.toThrow('/admin/system-health')
    expect(fetch).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
  })
  it('requires a current admin before reading or resolving issues', async () => {
    auth.mockResolvedValueOnce(null)
    await expect(requireSystemHealthAdmin()).rejects.toThrow('/login')
    auth.mockResolvedValueOnce({ user: { id: adminId, role: 'staff' } })
    await expect(recordHealthIssue(new FormData())).rejects.toThrow('/?denied=system-health')
    expect(select).not.toHaveBeenCalled()
    auth.mockResolvedValue({ user: { id: adminId, role: 'admin' } })
    const limit = vi.fn().mockResolvedValueOnce([{ role: 'staff' }]).mockResolvedValueOnce([{ role: 'admin' }])
    select.mockReturnValue({ from: () => ({ where: () => ({ limit }) }) })
    await expect(resolveHealthIssue(new FormData())).rejects.toThrow('/?denied=system-health')
    expect(insert).not.toHaveBeenCalled()
    await expect(requireSystemHealthAdmin()).resolves.toBe(adminId)
  })

  it('only persists fixed safe workflow labels and a valid run reference', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const values = vi.fn().mockResolvedValue(undefined)
    insert.mockReturnValue({ values })
    await recordWorkflowEvent({ workflow: 'quote-tracker-servicem8', stage: 'bearer secret', outcome: 'failed', runId: adminId })
    await recordWorkflowEvent({ workflow: 'quote-tracker-servicem8', stage: 'list-data', outcome: 'failed', runId: 'customer@example.test' })
    await recordWorkflowEvent({ workflow: 'work-orders-publication', stage: 'published', outcome: 'succeeded', runId: adminId })
    await recordWorkflowEvent({ workflow: 'quote-tracker-servicem8', stage: 'list-data', outcome: 'failed', runId: adminId })
    expect(values).toHaveBeenCalledExactlyOnceWith({
      source: 'system-health.quote-tracker-servicem8.list', level: 'error', message: 'Load quote list',
      requestId: adminId, metadata: { stage: 'list-data' },
    })
  })

  it('returns within the telemetry write budget even if storage stalls', async () => {
    vi.useFakeTimers()
    const sinkFailure = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    insert.mockReturnValue({ values: () => new Promise(() => undefined) })
    const request = recordWorkflowEvent({ workflow: 'quote-tracker-web', stage: 'list-data', outcome: 'succeeded', runId: adminId })
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(request).resolves.toBeUndefined()
    expect(sinkFailure).toHaveBeenCalledWith(expect.stringContaining('system-health.write'))
  })

  it('exposes only quiet readiness status to the independent authenticated checker', async () => {
    vi.stubEnv('SYSTEM_HEALTH_PROBE_SECRET', '')
    expect((await readiness()).status).toBe(404)
    vi.stubEnv('SYSTEM_HEALTH_PROBE_SECRET', secret)
    expect((await readiness('wrong')).status).toBe(401)
    expect(execute).not.toHaveBeenCalled()

    execute.mockRejectedValueOnce(new Error('private database address')).mockResolvedValueOnce([])
    const failure = await readiness()
    expect(failure.status).toBe(503)
    expect(failure.headers.get('cache-control')).toBe('no-store')
    expect(await failure.text()).toBe('')
    expect((await readiness()).status).toBe(200)
  })
})
