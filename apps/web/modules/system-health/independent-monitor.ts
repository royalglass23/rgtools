export const CHECK_LABELS = {
  rgtools: 'RGTools website',
  'servicem8-launch': 'Add-on launch preflight',
  readiness: 'RGTools readiness',
  calculator: 'Cost Calculator page',
  pricing: 'Published pricing',
  viewer: 'Cloudflare quote viewer',
  tracker: 'Cloudflare tracker preflight',
  r2: 'Cloudflare R2 bucket',
  neon: 'Neon database connection',
} as const

const STAGES: Record<CheckId, Readonly<Record<string, string>>> = {
  rgtools: { 'rgtools-http': 'Load RGTools sign-in page' },
  'servicem8-launch': {
    'servicem8-manifest': 'Read the ServiceM8 add-on manifest',
    'servicem8-menu': 'Find the RGTools menu entry',
    'servicem8-callback': 'Check the ServiceM8 launch callback',
  },
  readiness: { 'readiness-config': 'Configure readiness token', 'readiness-access': 'Authorize readiness check', 'readiness-http': 'Read application readiness' },
  calculator: { 'calculator-page': 'Read calculator page' },
  pricing: { 'pricing-read': 'Read fresh published pricing' },
  viewer: { 'viewer-http': 'Read quote viewer endpoint' },
  tracker: { 'tracker-http': 'Check tracker preflight' },
  r2: { 'r2-config': 'Configure read-only R2 access', 'r2-access': 'Authorize R2 metadata read', 'r2-bucket': 'Read R2 bucket metadata' },
  neon: { 'neon-config': 'Configure dedicated Neon connection', 'neon-access': 'Authorize Neon probe', 'neon-query': 'Run a read-only Neon query' },
}

type CheckId = keyof typeof CHECK_LABELS
type CheckStatus = 'healthy' | 'failing' | 'unverified'

export type IndependentCheck = {
  id: CheckId
  label: string
  status: CheckStatus
  stage: string
  checkedAt: string | null
  lastSuccessAt: string | null
  incidentSince: string | null
  recoveredAt: string | null
}

export type IndependentMonitor =
  | { state: 'unconfigured' | 'unavailable' | 'misconfigured' }
  | {
    state: 'current' | 'stale' | 'waiting'
    lastCompletedAt: string | null
    checks: IndependentCheck[]
    recentEvents: Array<{ id: CheckId; stage: string; kind: 'failed' | 'recovered'; at: string }>
    notificationIssue: boolean
  }

const MAX_AGE_MS = 45 * 60 * 1000

function jsonObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null
  const time = new Date(value)
  return Number.isFinite(time.getTime()) && time.toISOString() === value ? value : null
}

function checkId(value: unknown): value is CheckId {
  return typeof value === 'string' && Object.hasOwn(CHECK_LABELS, value)
}

function checkStatus(value: unknown): value is CheckStatus {
  return value === 'healthy' || value === 'failing' || value === 'unverified'
}

function stageLabel(id: CheckId, stage: unknown) {
  return typeof stage === 'string' && Object.hasOwn(STAGES[id], stage) ? STAGES[id][stage] : 'Check stage unavailable'
}

export async function readIndependentMonitor(
  env: Partial<Record<'SYSTEM_HEALTH_MONITOR_URL' | 'SYSTEM_HEALTH_MONITOR_TOKEN', string>> = {
    SYSTEM_HEALTH_MONITOR_URL: process.env.SYSTEM_HEALTH_MONITOR_URL,
    SYSTEM_HEALTH_MONITOR_TOKEN: process.env.SYSTEM_HEALTH_MONITOR_TOKEN,
  },
  request: typeof fetch = fetch,
  now = Date.now(),
): Promise<IndependentMonitor> {
  const base = env.SYSTEM_HEALTH_MONITOR_URL
  const token = env.SYSTEM_HEALTH_MONITOR_TOKEN
  if (!base && !token) return { state: 'unconfigured' }
  if (!base || !token || token.length < 32) return { state: 'misconfigured' }
  let endpoint: URL
  try {
    endpoint = new URL(base)
  } catch {
    return { state: 'misconfigured' }
  }
  if (endpoint.protocol !== 'https:' || !/^rg-system-health\.[a-z0-9-]+\.workers\.dev$/.test(endpoint.hostname)
    || endpoint.username || endpoint.password || endpoint.port || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
    return { state: 'misconfigured' }
  }

  try {
    const response = await request(new URL('/status', endpoint), {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(3_000),
    })
    if (response.status === 401 || response.status === 403) return { state: 'misconfigured' }
    if (!response.ok) return { state: 'unavailable' }
    const snapshot = jsonObject(await response.json())
    if (!snapshot || !Array.isArray(snapshot.checks) || snapshot.checks.length > Object.keys(CHECK_LABELS).length) {
      return { state: 'unavailable' }
    }
    const checks: IndependentCheck[] = []
    const distinct = new Set<CheckId>()
    for (const item of snapshot.checks) {
      const check = jsonObject(item)
      if (!check || !checkId(check.id) || !checkStatus(check.status) || distinct.has(check.id)) return { state: 'unavailable' }
      distinct.add(check.id)
      checks.push({
        id: check.id,
        label: CHECK_LABELS[check.id],
        status: check.status,
        stage: stageLabel(check.id, check.stage),
        checkedAt: timestamp(check.checkedAt),
        lastSuccessAt: timestamp(check.lastSuccessAt),
        incidentSince: timestamp(check.incidentSince),
        recoveredAt: timestamp(check.recoveredAt),
      })
    }
    const recentEvents = Array.isArray(snapshot.recentEvents) ? snapshot.recentEvents.slice(0, 10).flatMap((item) => {
      const event = jsonObject(item)
      const at = timestamp(event?.at)
      if (!event || !at || !checkId(event.id) || (event.kind !== 'failed' && event.kind !== 'recovered')) return []
      const kind: 'failed' | 'recovered' = event.kind
      return [{ id: event.id, stage: stageLabel(event.id, event.stage), kind, at }]
    }) : []
    const evidence = { lastCompletedAt: timestamp(snapshot.lastCompletedAt), checks, recentEvents, notificationIssue: snapshot.notificationIssue === true }
    if (!evidence.lastCompletedAt) return snapshot.lastCompletedAt === null && !checks.length
      ? { state: 'waiting', ...evidence }
      : { state: 'unavailable' }
    const age = now - Date.parse(evidence.lastCompletedAt)
    if (age < -60_000) return { state: 'unavailable' }
    return { state: age > MAX_AGE_MS ? 'stale' : 'current', ...evidence }
  } catch {
    return { state: 'unavailable' }
  }
}
