const REQUEST_TIMEOUT_MS = 5_000
const RGTOOLS = 'https://www.rgtools.co.nz'
const CALCULATOR = 'https://royalglass.co.nz/'
const VIEWER = 'https://quotes.royalglass.co.nz'
const TRACKER = 'https://track.royalglass.co.nz/track'
const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4'
const R2_PAGE_SIZE = 100
const CALCULATOR_MARKER = /cost calculator|estimate my glass project/i

function headerValue(value, minimum = 1) {
  return typeof value === 'string' && value.length >= minimum && value.length <= 4096 && /^[\x21-\x7e]+$/.test(value)
}

function tokens(headers, name) {
  return (headers.get(name) ?? '').split(',').map((token) => token.trim())
}

function discard(response) {
  // An unavailable endpoint can return a large or sensitive error page.
  void response.body?.cancel().catch(() => {})
}

async function readText(response, maxBytes, marker) {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > maxBytes) return ''
      text += decoder.decode(value, { stream: true })
      if (marker?.test(text)) return text
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

async function readJson(response, maxBytes) {
  const body = await readText(response, maxBytes)
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

function neonEndpoint(dsn) {
  if (!headerValue(dsn)) return null
  const url = URL.parse(dsn)
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !url.username || !url.password ||
      url.hash || (url.port && url.port !== '5432') || !/^\/[^/]+$/.test(url.pathname) ||
      !/^ep-[a-z0-9-]+\.(?:c-[a-z0-9-]+\.)?[a-z0-9-]+\.(?:aws|azure|gcp)\.neon\.tech$/.test(url.hostname)) {
    return null
  }
  // Match the Neon serverless driver's non-JWT endpoint derivation.
  return `https://api.${url.hostname.split('.').slice(1).join('.')}/sql`
}

const checks = {
  rgtools: {
    stage: 'rgtools-http',
    async run(request) {
      const response = await request(`${RGTOOLS}/login`)
      discard(response)
      return response.status === 200
    },
  },
  'servicem8-launch': {
    stage: 'servicem8-manifest',
    async run(request) {
      const response = await request(`${RGTOOLS}/api/ops-dashboard/manifest`)
      if (response.status !== 200) {
        discard(response)
        return false
      }
      const manifest = await readJson(response, 64 * 1024)
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false
      if (!Array.isArray(manifest?.menuItems) || !manifest.menuItems.some(
        (item) => item?.type === 'addon' && item.event === 'ops_dashboard_menu',
      )) return { stage: 'servicem8-menu', status: 'failing' }

      const stage = 'servicem8-callback'
      try {
        const callback = await request(`${RGTOOLS}/api/ops-dashboard/events`, { method: 'OPTIONS' })
        discard(callback)
        return { stage, status: callback.ok && tokens(callback.headers, 'allow').includes('POST') ? 'healthy' : 'failing' }
      } catch {
        return { stage, status: 'failing' }
      }
    },
  },
  readiness: {
    stage: 'readiness-http',
    async run(request, env) {
      if (!headerValue(env.RGTOOLS_READINESS_SECRET, 32)) return 'readiness-config'
      const response = await request(`${RGTOOLS}/api/system-health/ready`, {
        headers: { authorization: `Bearer ${env.RGTOOLS_READINESS_SECRET}` },
      })
      discard(response)
      if (response.status === 401 || response.status === 403) return 'readiness-access'
      if (response.status === 404) return 'readiness-config'
      return response.status === 200
    },
  },
  calculator: {
    stage: 'calculator-page',
    async run(request) {
      const response = await request(CALCULATOR)
      if (response.status !== 200) {
        discard(response)
        return false
      }
      return CALCULATOR_MARKER.test(await readText(response, 2 * 1024 * 1024, CALCULATOR_MARKER))
    },
  },
  pricing: {
    stage: 'pricing-read',
    async run(request) {
      const response = await request(`${RGTOOLS}/api/pricing?health=${crypto.randomUUID()}`, {
        headers: { 'cache-control': 'no-cache' },
      })
      if (response.status !== 200) {
        discard(response)
        return false
      }
      const body = await readJson(response, 1024 * 1024)
      return Boolean(body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length)
    },
  },
  viewer: {
    stage: 'viewer-http',
    async run(request) {
      const response = await request(`${VIEWER}/privacy`)
      discard(response)
      return response.status === 200
    },
  },
  tracker: {
    stage: 'tracker-http',
    async run(request) {
      const response = await request(TRACKER, {
        method: 'OPTIONS',
        headers: {
          origin: VIEWER,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      })
      discard(response)
      const origin = response.headers.get('access-control-allow-origin')
      const methods = tokens(response.headers, 'access-control-allow-methods')
      const headers = tokens(response.headers, 'access-control-allow-headers').map((name) => name.toLowerCase())
      return response.status === 204 && (origin === '*' || origin === VIEWER)
        && (methods.includes('POST') || methods.includes('*'))
        && (headers.includes('content-type') || headers.includes('*'))
    },
  },
  r2: {
    stage: 'r2-bucket',
    async run(request, env) {
      if (!headerValue(env.R2_API_TOKEN) || typeof env.R2_ACCOUNT_ID !== 'string' ||
          !/^[0-9a-f]{32}$/i.test(env.R2_ACCOUNT_ID) || typeof env.R2_BUCKET !== 'string' ||
          !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.R2_BUCKET)) return 'r2-config'
      const query = new URLSearchParams({ name_contains: env.R2_BUCKET, per_page: String(R2_PAGE_SIZE) })
      const response = await request(`${CLOUDFLARE_API}/accounts/${env.R2_ACCOUNT_ID}/r2/buckets?${query}`, {
        headers: { authorization: `Bearer ${env.R2_API_TOKEN}` },
      })
      if (response.status !== 200) {
        discard(response)
        return response.status === 401 || response.status === 403 ? 'r2-access' : false
      }
      const body = await readJson(response, 128 * 1024)
      const buckets = body?.result?.buckets
      if (body?.success !== true || !Array.isArray(buckets)) return 'r2-config'
      if (buckets.some((bucket) => bucket?.name === env.R2_BUCKET)) return true
      if (body.result_info?.cursor || buckets.length >= R2_PAGE_SIZE || buckets.some((bucket) => typeof bucket?.name !== 'string')) {
        return 'r2-config'
      }
      return false
    },
  },
  neon: {
    stage: 'neon-query',
    async run(request, env) {
      const endpoint = neonEndpoint(env.NEON_PROBE_URL)
      if (!endpoint) return 'neon-config'
      const response = await request(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'neon-connection-string': env.NEON_PROBE_URL,
          'neon-raw-text-output': 'true',
          'neon-array-mode': 'true',
          'neon-batch-read-only': 'true',
        },
        body: JSON.stringify({ queries: [{ query: 'SELECT 1', params: [] }] }),
      })
      if (response.status === 400) {
        // Neon may surface a PostgreSQL auth SQLSTATE in HTTP 400.
        const code = (await readJson(response, 4096))?.code
        return code === '28P01' || code === '28000' ? 'neon-access' : false
      }
      if (response.status !== 200) {
        discard(response)
        return response.status === 401 || response.status === 403 ? 'neon-access' : false
      }
      return (await readJson(response, 16 * 1024))?.results?.[0]?.rows?.[0]?.[0] === '1'
    },
  },
}

export const PROBE_IDS = Object.freeze(Object.keys(checks))
const hourlyProbes = new Set(['readiness', 'pricing', 'neon'])
const quarterHourlyProbeIds = PROBE_IDS.filter((id) => !hourlyProbes.has(id))

export function probeScheduled(env, scheduledTime, fetcher = fetch) {
  const ids = new Date(scheduledTime).getUTCMinutes() === 0 ? PROBE_IDS : quarterHourlyProbeIds
  return probeAll(env, fetcher, ids)
}

export async function probeAll(env, fetcher = fetch, ids = PROBE_IDS) {
  return Promise.all(ids.map(async (id) => {
    const { stage, run } = checks[id]
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const request = (url, init) => fetcher(url, { ...init, signal, cache: 'no-store', redirect: 'manual' })
    try {
      const result = await run(request, env)
      if (typeof result === 'string') return { id, stage: result, status: 'unverified' }
      if (typeof result === 'object') return { id, ...result }
      return { id, stage, status: result === true ? 'healthy' : 'failing' }
    } catch {
      return { id, stage, status: 'failing' }
    }
  }))
}
