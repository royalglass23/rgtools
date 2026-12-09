const KEY = 'monitor'
const FAILURE_CONFIRMATION_COUNT = 2
const STALE_AFTER_MS = 45 * 60_000
const HISTORY_LIMIT = 40
const PENDING_LIMIT = 128
const SENDS_PER_ROUND = 8
const EMAIL_ATTEMPT_MS = 3_000

function emptyState() {
  return {
    lastScheduledTime: null,
    lastCompletedAt: null,
    checks: [],
    recentEvents: [],
    pending: [],
    overflow: false,
  }
}

function notificationIssue(state) {
  return state.pending.length > 0 || state.overflow
}

export async function readStatus(storage) {
  const state = await storage.get(KEY) ?? emptyState()
  return {
    lastCompletedAt: state.lastCompletedAt,
    checks: state.checks.map(({ failures, firstFailureAt, ...check }) => check),
    recentEvents: state.recentEvents,
    notificationIssue: notificationIssue(state),
  }
}

export async function heartbeatStatus(storage, now = Date.now()) {
  const state = await storage.get(KEY) ?? emptyState()
  const completed = Date.parse(state.lastCompletedAt)
  return Number.isFinite(completed) && now - completed <= STALE_AFTER_MS && !notificationIssue(state) ? 200 : 503
}

function advanceCheck(previous, result, checkedAt) {
  const check = {
    ...result,
    checkedAt,
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    firstFailureAt: null,
    incidentSince: previous?.incidentSince ?? null,
    recoveredAt: previous?.recoveredAt ?? null,
    failures: 0,
  }
  let kind
  if (check.status === 'healthy') {
    check.lastSuccessAt = checkedAt
    if (check.incidentSince) {
      check.incidentSince = null
      check.recoveredAt = checkedAt
      kind = 'recovered'
    }
  } else if (check.status === 'failing') {
    check.failures = Math.min(FAILURE_CONFIRMATION_COUNT, (previous?.failures ?? 0) + 1)
    check.firstFailureAt = previous?.firstFailureAt ?? checkedAt
    if (!check.incidentSince && check.failures === FAILURE_CONFIRMATION_COUNT) {
      check.incidentSince = check.firstFailureAt
      check.recoveredAt = null
      kind = 'failed'
    }
  }
  return {
    check,
    event: kind ? {
      id: check.id, kind, stage: check.stage, at: checkedAt, lastSuccessAt: check.lastSuccessAt,
    } : null,
  }
}

async function boundedDelivery(deliver, event, timeoutMs) {
  let timer
  try {
    await Promise.race([
      Promise.resolve().then(() => deliver(event)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Alert delivery timed out')), timeoutMs) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function deliverPending(storage, state, deliver, timeoutMs) {
  const blocked = new Set()
  let attempts = 0
  for (const event of [...state.pending]) {
    if (blocked.has(event.id)) continue
    if (attempts >= SENDS_PER_ROUND) break
    attempts++
    try {
      await boundedDelivery(deliver, event, timeoutMs)
    } catch {
      blocked.add(event.id)
      continue
    }
    state.pending.splice(state.pending.indexOf(event), 1)
    await storage.put(KEY, state)
  }
}

export async function runRound({ storage, probes, deliver, scheduledTime, now = Date.now, deliveryTimeoutMs = EMAIL_ATTEMPT_MS }) {
  const state = await storage.get(KEY) ?? emptyState()
  if (state.lastScheduledTime === null || scheduledTime > state.lastScheduledTime) {
    const observations = await probes()
    const checkedAt = new Date(now()).toISOString()
    const checks = new Map(state.checks.map((check) => [check.id, check]))
    const next = observations.map((result) => advanceCheck(
      checks.get(result.id), result, checkedAt,
    ))
    const events = next.flatMap(({ event }) => event ? [event] : [])
    for (const { check } of next) checks.set(check.id, check)
    state.checks = [...checks.values()]
    state.recentEvents = [...events, ...state.recentEvents].slice(0, HISTORY_LIMIT)
    state.pending.push(...events)
    if (state.pending.length > PENDING_LIMIT) {
      state.overflow = true
      state.pending.length = PENDING_LIMIT
    }
    state.lastScheduledTime = scheduledTime
    state.lastCompletedAt = checkedAt
    await storage.put(KEY, state)
  }
  await deliverPending(storage, state, deliver, deliveryTimeoutMs)
}
