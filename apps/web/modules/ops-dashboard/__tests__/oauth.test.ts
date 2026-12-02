import { describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/db', () => ({ db: {} }))
vi.mock('@/lib/dashboard-access', () => ({ getDashboardUser: async () => null }))
import { createOpsOAuth } from '../oauth'
import { issueOpsSetup } from '../auth'

const now = new Date('2026-12-01T21:00:00.000Z')
const config = { enabled: true as const, appId: 'fictional-app', appSecret: 'fictional-ops-oauth-secret-'.repeat(2), accountUuid: '41200000-0000-4000-8000-000000000001', baseUrl: 'https://www.rgtools.co.nz' }
const admin = { id: '41200000-0000-4000-8000-000000000002', username: 'Fictional setup admin', role: 'admin' as const }
function fixture(vendorUuid = config.accountUuid) {
  const fetcher = vi.fn(async (url: string | URL | Request) => Response.json(String(url).includes('access_token') ? { access_token: 'fictional-access-token' } : [{ uuid: vendorUuid }]))
  const record = vi.fn(async () => true)
  const overrides = { config: () => config, currentAdmin: async () => admin, adminById: async () => admin, record, fetch: fetcher as typeof fetch, now: () => now }
  const setup = issueOpsSetup(admin.id, config, now)
  const request = () => new Request(config.baseUrl + '/api/ops-dashboard/oauth/callback?' + new URLSearchParams({ code: 'fictional-code', state: setup.state }), { headers: { Cookie: `rg_ops_setup=${setup.nonce}` } })
  return { fetcher, record, overrides, setup, request, handlers: createOpsOAuth(overrides) }
}

describe('Ops Dashboard one-time OAuth setup', () => {
  it('requests only vendor access and binds setup to an HttpOnly browser cookie', async () => {
    const { handlers } = fixture()
    const response = await handlers.start()
    expect(response.status).toBe(303)
    const target = new URL(response.headers.get('location')!)
    expect(target.origin).toBe('https://go.servicem8.com')
    expect(target.searchParams.get('scope')).toBe('vendor')
    expect(target.searchParams.get('redirect_uri')).toBe(config.baseUrl + '/api/ops-dashboard/oauth/callback')
    expect(target.searchParams.get('client_secret')).toBeNull()
    expect(response.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Lax')
    expect(response.headers.get('set-cookie')).toContain('Secure')
  })
  it('requires a current administrator before initiating account consent', async () => {
    const { overrides, fetcher } = fixture()
    const response = await createOpsOAuth({ ...overrides, currentAdmin: async () => null }).start()
    expect(response.status).toBe(403); expect(fetcher).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toBeNull()
  })
  it('rejects a callback without the browser nonce before token exchange', async () => {
    const { handlers, setup, fetcher } = fixture()
    const response = await handlers.callback(new Request(config.baseUrl + '/api/ops-dashboard/oauth/callback?' + new URLSearchParams({ code: 'fictional-code', state: setup.state })))
    expect(response.status).toBe(400); expect(fetcher).not.toHaveBeenCalled()
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
  })
  it('rechecks the setup administrator role after the ServiceM8 redirect', async () => {
    const { overrides, request, fetcher } = fixture()
    const response = await createOpsOAuth({ ...overrides, adminById: async () => ({ ...admin, role: 'staff' }) }).callback(request())
    expect(response.status).toBe(403); expect(fetcher).not.toHaveBeenCalled()
  })
  it('does not record an authorised grant for the wrong ServiceM8 account', async () => {
    const { handlers, request, record } = fixture('41200000-0000-4000-8000-000000000099')
    expect((await handlers.callback(request())).status).toBe(403)
    expect(record).not.toHaveBeenCalled()
  })
  it('verifies the account and records only safe activation metadata, never tokens', async () => {
    const { handlers, request, record, fetcher } = fixture()
    const response = await handlers.callback(request())
    expect(response.status).toBe(200)
    expect(fetcher.mock.calls.map(call => String(call[0]))).toEqual(['https://go.servicem8.com/oauth/access_token', 'https://api.servicem8.com/api_1.0/vendor.json'])
    expect(record).toHaveBeenCalledWith(expect.any(String), admin.id, config.accountUuid)
    expect(JSON.stringify(record.mock.calls)).not.toContain('fictional-access-token')
    expect(await response.text()).not.toContain('fictional-access-token')
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
  })
})
