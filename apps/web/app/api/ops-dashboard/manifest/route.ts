import { getOpsConfig } from '@/modules/ops-dashboard/config'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

export function GET() {
  try {
    const config = getOpsConfig()
    if (!config) return Response.json({ error: 'RGTools is disabled.' }, { status: 404, headers })
    const iconURL = new URL('/favicon-royalglass.png', config.baseUrl).toString()
    return Response.json({
      $schema: 'https://api.servicem8.com/api_1.0/addonsdk/manifest-schema/v1.json',
      name: 'RGTools', version: config.quoteLinkEnabled ? '0.2.0' : '0.1.0', oauth: { scope: 'vendor' },
      actions: config.quoteLinkEnabled ? [{
        name: 'Get RGTools quote link', type: 'online', entity: 'job',
        iconURL: new URL('/servicem8-quote-link.png', config.baseUrl).toString(),
        event: 'ops_get_quote_link', location: 'modal',
      }] : [],
      menuItems: [{ name: 'RGTools', type: 'addon', iconURL, event: 'ops_dashboard_menu' }],
    }, { headers })
  } catch {
    return Response.json({ error: 'RGTools is unavailable.' }, { status: 503, headers })
  }
}
