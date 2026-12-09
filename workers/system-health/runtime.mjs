import { heartbeatStatus, readStatus, runRound } from './monitor.mjs'

const STATUS_PATH = '/status'
const HEARTBEAT_PATH = '/heartbeat'
const RUN_PATH = '/run'
const PRIVATE_ORIGIN = 'https://monitor.internal'
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const encoder = new TextEncoder()

function emptyResponse(status) {
  return new Response(null, { status, headers })
}

async function authorized(request, secret) {
  if (typeof secret !== 'string' || secret.length < 32) return false
  const actual = request.headers.get('authorization')
  if (!actual || actual.length > 1024) return false
  const [given, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(actual)),
    crypto.subtle.digest('SHA-256', encoder.encode(`Bearer ${secret}`)),
  ])
  const givenBytes = new Uint8Array(given)
  const expectedBytes = new Uint8Array(expected)
  let difference = 0
  for (let index = 0; index < expectedBytes.length; index++) difference |= givenBytes[index] ^ expectedBytes[index]
  return difference === 0
}

function mailbox(value) {
  return typeof value === 'string' && value.length <= 254 && /^[a-z0-9._+%-]+@[a-z0-9.-]+.[a-z]{2,}$/i.test(value)
}

function alertsConfigured(env) {
  return typeof env.ALERT_EMAIL?.send === 'function' && mailbox(env.ALERT_FROM) && mailbox(env.ALERT_TO)
}

const systemLabels = {
  rgtools: 'RGTools portal',
  'servicem8-launch': 'ServiceM8 Quote Tracker launch preflight',
  readiness: 'RGTools readiness',
  calculator: 'Cost Calculator page',
  pricing: 'Cost Calculator pricing',
  viewer: 'Cloudflare quote viewer',
  tracker: 'Cloudflare tracker preflight',
  r2: 'Cloudflare R2 quote storage',
  neon: 'Neon database',
}

function formatAucklandTime(date) {
  return date.toLocaleString('en-NZ', {
    timeZone: 'Pacific/Auckland',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).replace(/[\u00a0\u202f]/g, ' ')
}

export function composeStaffAlert(env, event) {
  if (!alertsConfigured(env)) throw new Error('Staff alert binding is unavailable')
  const change = event.kind === 'failed' ? 'Failure' : 'Recovery'
  const label = systemLabels[event.id] ?? 'System Health dependency'
  const from = env.ALERT_FROM
  const to = env.ALERT_TO
  const at = new Date(event.at)
  const lastSuccess = event.lastSuccessAt == null
    ? 'No successful check recorded'
    : formatAucklandTime(new Date(event.lastSuccessAt))
  const messageId = `<system-health-${event.id}-${event.kind}-${at.getTime()}@${from.split('@')[1]}>`
  const raw = [
    `From: ${from}`, `To: ${to}`, `Subject: [System Health] ${change}: ${label}`,
    `Date: ${at.toUTCString()}`, `Message-ID: ${messageId}`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', '',
    `${change}: ${label}`, `Stage: ${event.stage}`, `Observed: ${formatAucklandTime(at)}`,
    `Last success: ${lastSuccess}`, '',
  ].join('\r\n')
  return { from, to, raw }
}

export function makeRuntime({ probes, mail, now = Date.now }) {
  function getMonitor(env) {
    return env.MONITOR.get(env.MONITOR.idFromName('system-health'))
  }

  const worker = {
    async fetch(request, env) {
      const path = new URL(request.url).pathname
      if (request.method !== 'GET' || ![STATUS_PATH, HEARTBEAT_PATH].includes(path)) return emptyResponse(404)
      if (typeof env.STATUS_TOKEN !== 'string' || env.STATUS_TOKEN.length < 32) return emptyResponse(404)
      if (!await authorized(request, env.STATUS_TOKEN)) return emptyResponse(401)
      return getMonitor(env).fetch(PRIVATE_ORIGIN + path)
    },

    scheduled(controller, env, context) {
      const run = getMonitor(env).fetch(PRIVATE_ORIGIN + RUN_PATH, {
        method: 'POST',
        headers: { 'x-scheduled-time': String(controller.scheduledTime) },
      }).then((response) => {
        if (!response.ok) throw new Error('System Health scheduled round did not complete')
      })
      context.waitUntil(run)
    },
  }

  class Monitor {
    constructor(context, env) {
      this.storage = context.storage
      this.env = env
      this.running = null
    }

    async fetch(request) {
      const path = new URL(request.url).pathname
      if (request.method === 'GET' && path === STATUS_PATH) {
        const status = await readStatus(this.storage)
        return Response.json({
          ...status,
          notificationIssue: status.notificationIssue || !alertsConfigured(this.env),
        }, { headers })
      }
      if (request.method === 'GET' && path === HEARTBEAT_PATH) {
        return emptyResponse(alertsConfigured(this.env) ? await heartbeatStatus(this.storage, now()) : 503)
      }
      if (request.method !== 'POST' || path !== RUN_PATH) return emptyResponse(404)

      const scheduledTime = Number(request.headers.get('x-scheduled-time'))
      if (!Number.isSafeInteger(scheduledTime) || scheduledTime <= 0) return emptyResponse(400)
      while (this.running) {
        // Wait for the preceding round even if its storage or probe failed.
        // Only the caller that started that round reports its failure.
        await this.running.catch(() => {})
      }
      this.running = runRound({
        storage: this.storage, scheduledTime, now,
        probes: () => probes(this.env, scheduledTime),
        deliver: (event) => mail(this.env, composeStaffAlert(this.env, event)),
      })
      try {
        await this.running
        return emptyResponse(204)
      } finally {
        this.running = null
      }
    }
  }
  return { worker, Monitor }
}
