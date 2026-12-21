import { describe, expect, it, vi } from 'vitest'
import { runIndependentCheck } from '../independent-checks'

function fixture() {
  return { fetch: vi.fn<typeof fetch>(), database: vi.fn().mockResolvedValue(undefined), pricing: vi.fn(), storage: vi.fn() }
}

describe('On-demand independent checks', () => {
  it('runs only the selected endpoint with no cache or redirects', async () => {
    const deps = fixture()
    deps.fetch.mockResolvedValue(new Response(null, { status: 200 }))
    expect((await runIndependentCheck('rgtools', deps)).result).toBe('healthy')
    expect(deps.fetch).toHaveBeenCalledExactlyOnceWith('https://www.rgtools.co.nz/login', expect.objectContaining({ cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal) }))
    expect(deps.database).not.toHaveBeenCalled()
  })
  it('checks manifest and callback without launching a staff session', async () => {
    const deps = fixture()
    deps.fetch.mockResolvedValueOnce(Response.json({ menuItems: [{ type: 'addon', event: 'ops_dashboard_menu' }] }))
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: { allow: 'OPTIONS, POST' } }))
    expect(await runIndependentCheck('servicem8-launch', deps)).toEqual({ result: 'healthy', detail: expect.stringContaining('signed staff launch needs a real workflow test') })
    expect(deps.fetch).toHaveBeenLastCalledWith('https://www.rgtools.co.nz/api/ops-dashboard/events', expect.objectContaining({ method: 'OPTIONS' }))
  })
  it('does not treat app credentials as independent Neon proof', async () => {
    const deps = fixture()
    expect((await runIndependentCheck('neon', deps)).result).toBe('unverified')
    expect(deps.database).not.toHaveBeenCalled()
    expect(deps.fetch).not.toHaveBeenCalled()
    expect((await runIndependentCheck('readiness', deps)).result).toBe('healthy')
    expect(deps.database).toHaveBeenCalledOnce()
  })
  it('withholds success for invalid preflight and hides private errors', async () => {
    const deps = fixture()
    deps.fetch.mockResolvedValueOnce(Response.json({ menuItems: [] }))
    expect((await runIndependentCheck('servicem8-launch', deps)).result).toBe('failing')
    expect(deps.fetch).toHaveBeenCalledOnce()
    deps.database.mockRejectedValue(new Error('private connection string'))
    expect(await runIndependentCheck('readiness', deps)).toEqual({ result: 'failing', detail: 'Read-only probe failed or timed out.' })
  })
})
