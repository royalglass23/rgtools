import { UUID } from '@/modules/loss-review/domain'

export interface OpsConfig {
  enabled: true
  appSecret: string
  accountUuid: string
  baseUrl: string
  appId?: string
}

const APPROVED_ORIGINS = new Set([
  'https://www.rgtools.co.nz',
  'https://rgtools-git-dev-royalglass-debugs-projects.vercel.app',
])

export function getOpsConfig(env: Record<string, string | undefined> = process.env): OpsConfig | null {
  if (env.OPS_DASHBOARD_ENABLED === undefined || env.OPS_DASHBOARD_ENABLED === 'false') return null
  if (env.OPS_DASHBOARD_ENABLED !== 'true') throw new Error('Invalid Ops Dashboard enable setting.')
  const appSecret = env.OPS_DASHBOARD_APP_SECRET
  const accountUuid = env.OPS_DASHBOARD_ACCOUNT_UUID
  const base = env.OPS_DASHBOARD_BASE_URL
  if (!appSecret || appSecret.length < 32 || !accountUuid || !UUID.test(accountUuid) || !base) {
    throw new Error('Ops Dashboard configuration is incomplete.')
  }
  let url: URL
  try { url = new URL(base) } catch { throw new Error('Invalid Ops Dashboard origin.') }
  const testOrigin = env.NODE_ENV === 'test' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
  if ((!APPROVED_ORIGINS.has(url.origin) && !testOrigin) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Unapproved Ops Dashboard origin.')
  }
  const appId = env.OPS_DASHBOARD_APP_ID
  if (appId !== undefined && (!appId.trim() || appId.length > 256 || /\s/.test(appId))) throw new Error('Invalid Ops Dashboard app identifier.')
  return { enabled: true, appSecret, accountUuid: accountUuid.toLowerCase(), baseUrl: url.origin, ...(appId ? { appId } : {}) }
}
