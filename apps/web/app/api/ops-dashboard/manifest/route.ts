import { getOpsConfig } from '@/modules/ops-dashboard/config'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

export function GET() {
  try {
    const config = getOpsConfig()
    if (!config) return Response.json({ error: 'Ops Dashboard is disabled.' }, { status: 404, headers })
    const iconURL = new URL('/favicon-royalglass.png', config.baseUrl).toString()
    return Response.json({
      $schema: 'https://api.servicem8.com/api_1.0/addonsdk/manifest-schema/v1.json',
      name: 'Ops Dashboard', version: '0.1.0', oauth: { scope: 'vendor' },
      actions: [{ name: 'Review loss', type: 'online', entity: 'job', iconURL, event: 'ops_loss_review', location: 'modal' }],
      menuItems: [{ name: 'Ops Dashboard', type: 'addon', iconURL, event: 'ops_dashboard_menu' }],
    }, { headers })
  } catch {
    return Response.json({ error: 'Ops Dashboard is unavailable.' }, { status: 503, headers })
  }
}
