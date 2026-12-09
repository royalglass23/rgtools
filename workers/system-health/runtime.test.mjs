import assert from 'node:assert/strict'
import { test } from 'node:test'
import { composeStaffAlert, makeRuntime } from './runtime.mjs'
import { probeAll } from './probes.mjs'

const token = 'example-monitor-token'.repeat(3)
const initial = Date.UTC(2026, 5, 1)

function fixture() {
  const saved = new Map()
  const sent = []
  let time = initial
  let evidence
  let executions = 0
  const alarms = makeRuntime({
    probes: async (_env, scheduledTime) => {
      assert.equal(scheduledTime, time)
      executions++
      return evidence
    },
    mail: async (_env, message) => { sent.push(message) },
    now: () => time + 100,
  })
  const env = {
    STATUS_TOKEN: token,
    ALERT_EMAIL: { send() { throw Error('fixture must never use a real provider') } },
    ALERT_FROM: 'health@example.invalid',
    ALERT_TO: 'staff@example.invalid',
  }
  const context = { storage: {
    async get(key) { return structuredClone(saved.get(key)) },
    async put(key, value) { saved.set(key, structuredClone(value)) },
  } }
  let object = new alarms.Monitor(context, env)
  env.MONITOR = {
    idFromName(name) { return name },
    get() { return { fetch: (...args) => object.fetch(new Request(...args)) } },
  }
  return {
    env, sent, executions: () => executions,
    restart: () => { object = new alarms.Monitor(context, env) },
    request: (path, auth, method = 'GET') => alarms.worker.fetch(
      new Request(`https://fixture.invalid${path}`, { method, headers: auth ? { Authorization: auth } : {} }), env,
    ),
    run: async (slot, observations) => {
      time = initial + slot * 15 * 60_000
      evidence = observations
      let pending
      alarms.worker.scheduled({ scheduledTime: time }, env, { waitUntil: (promise) => { pending = promise } })
      await pending
    },
  }
}

const readings = (rgtools, neon) => [
  { id: 'rgtools', stage: 'rgtools-http', status: rgtools },
  { id: 'neon', stage: 'neon-query', status: neon },
]

test('staff alert body shows Auckland daylight and standard time', () => {
  const { env } = fixture()
  const event = {
    id: 'rgtools',
    kind: 'failed',
    stage: 'rgtools-http',
    at: '2026-12-09T00:41:00.000Z',
    lastSuccessAt: '2026-06-09T01:39:00.000Z',
  }
  const { raw } = composeStaffAlert(env, event)
  assert.match(raw, /^Observed: 9 Dec 2026, 1:41 pm NZDT\r?$/m)
  assert.match(raw, /^Last success: 9 Jun 2026, 1:39 pm NZST\r?$/m)
  assert.match(raw, /^Date: Wed, 09 Dec 2026 00:41:00 GMT\r?$/m)
  const firstFailure = composeStaffAlert(env, { ...event, lastSuccessAt: null })
  assert.match(firstFailure.raw, /^Last success: No successful check recorded\r?$/m)
})

test('cron entry point retains incidents through object restart and delivers staff-only fixture messages', async () => {
  const run = fixture()
  await run.run(0, readings('failing', 'healthy'))
  run.restart()
  await run.run(1, readings('failing', 'healthy'))
  await run.run(2, readings('healthy', 'failing'))
  run.restart()
  await run.run(3, readings('healthy', 'failing'))
  await run.run(4, readings('healthy', 'healthy'))
  assert.deepEqual(run.sent.map(({ raw }) => raw.match(/^Subject: (.+)$/m)?.[1]), [
    '[System Health] Failure: RGTools portal',
    '[System Health] Recovery: RGTools portal',
    '[System Health] Failure: Neon database',
    '[System Health] Recovery: Neon database',
  ])
  assert.ok(run.sent.every((message) => message.to === 'staff@example.invalid'))
  const result = await run.request('/status', `Bearer ${token}`)
  const body = await result.text()
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.equal(JSON.parse(body).recentEvents.length, 4)
  assert.ok(!body.includes('@example.invalid') && !body.includes(token))
  assert.equal((await run.request('/heartbeat', `Bearer ${token}`)).status, 200)
})

test('private status polls never start a round and the internal cron route is not public', async () => {
  const run = fixture()
  assert.equal((await run.request('/status')).status, 401)
  assert.equal((await run.request('/status', 'Bearer wrong')).status, 401)
  assert.equal((await run.request('/run', `Bearer ${token}`, 'POST')).status, 404)
  assert.equal((await run.request('/status', `Bearer ${token}`, 'POST')).status, 404)
  assert.equal((await run.request('/heartbeat', `Bearer ${token}`)).status, 503)
  assert.equal((await run.request('/status', `Bearer ${token}`)).status, 200)
  assert.equal(run.executions(), 0)
  assert.equal(run.sent.length, 0)
})

test('the scheduled ServiceM8 preflight restores the same incident after the callback recovers', async () => {
  const run = fixture()
  const reads = async (callbackReady) => probeAll({}, (url, init) => {
    if (new URL(url).pathname.endsWith('/manifest')) {
      assert.equal(init.method, undefined)
      return Response.json({ menuItems: [{ type: 'addon', event: 'ops_dashboard_menu' }] })
    }
    assert.equal(new URL(url).pathname, '/api/ops-dashboard/events')
    assert.equal(init.method, 'OPTIONS')
    assert.equal(init.body, undefined)
    return new Response(null, { status: 204, headers: { allow: callbackReady ? 'OPTIONS, POST' : 'OPTIONS' } })
  }, ['servicem8-launch'])
  await run.run(0, await reads(false))
  await run.run(1, await reads(false))
  const failed = await (await run.request('/status', `Bearer ${token}`)).json()
  assert.equal(failed.checks[0].stage, 'servicem8-callback')
  assert.equal(failed.checks[0].incidentSince, new Date(initial + 100).toISOString())

  await run.run(2, await reads(true))
  const recovered = await (await run.request('/status', `Bearer ${token}`)).json()
  assert.equal(recovered.checks[0].status, 'healthy')
  assert.equal(recovered.checks[0].recoveredAt, new Date(initial + 2 * 15 * 60_000 + 100).toISOString())
  assert.deepEqual(recovered.recentEvents.map(({ kind, stage }) => [kind, stage]), [
    ['recovered', 'servicem8-callback'], ['failed', 'servicem8-callback'],
  ])
  assert.equal(run.sent.length, 2)
  assert.ok(run.sent.every(({ to }) => to === 'staff@example.invalid'))
})

test('quarter-hour rounds preserve hourly evidence and the consecutive-failure count', async () => {
  const run = fixture()
  const status = async () => (await run.request('/status', `Bearer ${token}`)).json()
  await run.run(0, readings('healthy', 'failing'))
  const firstNeon = (await status()).checks.find(({ id }) => id === 'neon')
  for (const slot of [1, 2, 3]) await run.run(slot, readings('healthy', 'healthy').slice(0, 1))
  assert.deepEqual((await status()).checks.find(({ id }) => id === 'neon'), firstNeon)
  assert.equal(run.sent.length, 0)
  await run.run(4, readings('healthy', 'failing'))
  await run.run(5, readings('healthy', 'healthy').slice(0, 1))
  await run.run(8, readings('healthy', 'healthy'))
  assert.deepEqual((await status()).recentEvents.map(({ id, kind }) => [id, kind]), [
    ['neon', 'recovered'], ['neon', 'failed'],
  ])
  assert.equal(run.sent.length, 2)
})

test('missing staff notifier is visible before the first failure', async () => {
  const run = fixture()
  delete run.env.ALERT_EMAIL
  await run.run(0, readings('healthy', 'healthy'))
  const response = await run.request('/status', `Bearer ${token}`)
  assert.equal((await response.json()).notificationIssue, true)
  assert.equal((await run.request('/heartbeat', `Bearer ${token}`)).status, 503)
  assert.equal(run.sent.length, 0)
})
