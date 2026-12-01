import { eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { auditLog, users } from '@rgtools/db/schema'
import { getDashboardUser } from '@/lib/dashboard-access'
import { getOpsConfig } from './config'
import { issueOpsSetup, verifyOpsSetup } from './auth'

const COOKIE = 'rg_ops_setup'
const CALLBACK = '/api/ops-dashboard/oauth/callback'
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }
const defaults = {
  config: getOpsConfig,
  currentAdmin: getDashboardUser,
  adminById: async (id: string) => {
    const [user] = await db.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, id)).limit(1)
    return user ?? null
  },
  record: async (id: string, userId: string, accountUuid: string) => {
    const rows = await db.insert(auditLog).values({ id, actorId: userId, entityType: 'ops-dashboard.activation', action: 'ops-dashboard.oauth.connected', detail: { accountUuid, scope: 'vendor' } })
      .onConflictDoNothing({ target: auditLog.id }).returning({ id: auditLog.id })
    return rows.length === 1
  },
  fetch: globalThis.fetch,
  now: () => new Date(),
}

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('OAuth response unavailable')
  const reader = response.body.getReader(), chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > 65536) throw new Error('OAuth response exceeds limit')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => undefined) }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}
function cookie(nonce: string, secure: boolean, maxAge: number) {
  return `${COOKIE}=${nonce}; Path=/api/ops-dashboard/oauth; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
}
function readNonce(request: Request) {
  const entries = (request.headers.get('cookie') ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(`${COOKIE}=`))
  if (entries.length !== 1) throw new Error('Browser-bound setup state required')
  return entries[0].slice(COOKIE.length + 1)
}
function text(status: number, message: string, setCookie?: string) {
  return new Response(message, { status, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8', ...(setCookie ? { 'Set-Cookie': setCookie } : {}) } })
}

/** One-time private add-on setup; operational dashboards never store or use this OAuth token. */
export function createOpsOAuth(overrides: Partial<typeof defaults> = {}) {
  const deps = { ...defaults, ...overrides }
  return {
    async start(): Promise<Response> {
      const config = deps.config()
      if (!config) return text(404, 'Ops Dashboard is not enabled.')
      if (!config.appId) return text(503, 'Ops Dashboard add-on registration is not configured.')
      const admin = await deps.currentAdmin()
      if (!admin || admin.role !== 'admin') return text(403, 'An existing RGTools administrator must connect this add-on.')
      const setup = issueOpsSetup(admin.id, config, deps.now())
      const target = new URL('https://go.servicem8.com/oauth/authorize')
      target.search = new URLSearchParams({ response_type: 'code', client_id: config.appId, scope: 'vendor', redirect_uri: config.baseUrl + CALLBACK, state: setup.state }).toString()
      return new Response(null, { status: 303, headers: { ...headers, Location: target.toString(), 'Set-Cookie': cookie(setup.nonce, config.baseUrl.startsWith('https:'), 600) } })
    },
    async callback(request: Request): Promise<Response> {
      const config = deps.config()
      if (!config) return text(404, 'Ops Dashboard is not enabled.')
      const clear = cookie('', config.baseUrl.startsWith('https:'), 0)
      if (!config.appId) return text(503, 'Ops Dashboard add-on registration is not configured.', clear)
      try {
        const url = new URL(request.url)
        if (url.searchParams.getAll('code').length !== 1 || url.searchParams.getAll('state').length !== 1) return text(400, 'The ServiceM8 connection was not completed. Start setup again.', clear)
        const code = url.searchParams.get('code')!, state = url.searchParams.get('state')!
        if (!code.trim() || code.length > 2048) throw new Error('Invalid authorisation response')
        const setup = verifyOpsSetup(state, readNonce(request), config, deps.now())
        const admin = await deps.adminById(setup.userId)
        if (!admin || admin.role !== 'admin') return text(403, 'Administrator access changed. Connection stopped.', clear)
        const token = await boundedJson(await deps.fetch('https://go.servicem8.com/oauth/access_token', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: new URLSearchParams({ grant_type: 'authorization_code', client_id: config.appId, client_secret: config.appSecret, code, redirect_uri: config.baseUrl + CALLBACK }),
        }))
        if (!token || typeof token !== 'object' || !('access_token' in token) || typeof token.access_token !== 'string' || token.access_token.length > 8192 || !token.access_token || /[\r\n]/.test(token.access_token)) throw new Error('Invalid OAuth result')
        const vendor = await boundedJson(await deps.fetch('https://api.servicem8.com/api_1.0/vendor.json', {
          redirect: 'error', signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' },
        }))
        if (!Array.isArray(vendor) || vendor.length !== 1 || vendor[0]?.uuid?.toLowerCase() !== config.accountUuid.toLowerCase()) return text(403, 'This ServiceM8 account is not authorised for Ops Dashboard.', clear)
        const recorded = await deps.record(setup.replayId, admin.id, config.accountUuid)
        return text(recorded ? 200 : 409, recorded ? 'Ops Dashboard connected. Return to ServiceM8 and open Add-ons → Ops Dashboard.' : 'This connection was already recorded. Return to ServiceM8.', clear)
      } catch {
        return text(400, 'The ServiceM8 connection could not be verified. Start setup again; do not paste credentials into chat.', clear)
      }
    },
  }
}

export const startOpsOAuth = () => createOpsOAuth().start()
export const completeOpsOAuth = (request: Request) => createOpsOAuth().callback(request)
