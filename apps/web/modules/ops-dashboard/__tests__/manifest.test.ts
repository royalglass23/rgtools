// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getOpsConfig } from '../config'
import { GET } from '@/app/api/ops-dashboard/manifest/route'

vi.mock('../config', () => ({ getOpsConfig: vi.fn() }))
afterEach(() => vi.resetAllMocks())

describe('the isolated RGTools manifest', () => {
  it('stays unavailable when disabled or incompletely configured', async () => {
    vi.mocked(getOpsConfig).mockReturnValue(null)
    expect(GET().status).toBe(404)
    vi.mocked(getOpsConfig).mockImplementation(() => { throw new Error('configuration failed') })
    const unavailable = GET()
    expect(unavailable.status).toBe(503)
    expect(await unavailable.text()).not.toContain('configuration failed')
  })
  it('publishes one add-on menu without a redundant job action and with minimal OAuth scope', async () => {
    vi.mocked(getOpsConfig).mockReturnValue({ enabled: true, appSecret: 'fictional-only', accountUuid: '11111111-1111-4111-8111-111111111111', baseUrl: 'https://www.rgtools.co.nz' })
    const response = GET()
    const manifest = await response.json()
    expect(manifest.name).toBe('RGTools')
    expect(manifest.oauth).toEqual({ scope: 'vendor' })
    expect(manifest.menuItems).toEqual([{ name: 'RGTools', type: 'addon', iconURL: 'https://www.rgtools.co.nz/favicon-royalglass.png', event: 'ops_dashboard_menu' }])
    expect(manifest.actions).toEqual([])
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(JSON.stringify(manifest)).not.toContain('fictional-only')
  })
  it('advertises Get RGTools quote link only when its independent switch is enabled', async () => {
    vi.mocked(getOpsConfig).mockReturnValue({ enabled: true, quoteLinkEnabled: true, appSecret: 'fictional-only',
      accountUuid: '11111111-1111-4111-8111-111111111111', baseUrl: 'https://www.rgtools.co.nz' })
    const manifest = await GET().json()
    expect(manifest.actions).toEqual([{
      name: 'Get RGTools quote link', type: 'online', entity: 'job',
      iconURL: 'https://www.rgtools.co.nz/servicem8-quote-link.png', event: 'ops_get_quote_link', location: 'modal',
    }])
    expect(manifest.menuItems).toHaveLength(1)
    expect(manifest.oauth).toEqual({ scope: 'vendor' })
  })
})
