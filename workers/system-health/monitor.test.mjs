import assert from 'node:assert/strict'
import { test } from 'node:test'
import { heartbeatStatus, readStatus, runRound } from './monitor.mjs'

const minutes = (count) => count * 60_000
const start = Date.UTC(2026, 5, 1)
const checks = (rgtools, neon, tracker = 'healthy') => [
  { id: 'rgtools', stage: 'rgtools-http', status: rgtools },
  { id: 'neon', stage: 'neon-query', status: neon },
  { id: 'tracker', stage: 'tracker-http', status: tracker },
]

function fixture() {
  const saved = new Map()
  const sent = []
  const storage = {
    async get(key) { return structuredClone(saved.get(key)) },
    async put(key, value) { saved.set(key, structuredClone(value)) },
  }
  const deliver = async (event) => { sent.push(event) }
  const run = (slot, evidence, notify = deliver, deliveryTimeoutMs) => runRound({
    storage, scheduledTime: start + minutes(slot * 15),
    now: () => start + minutes(slot * 15) + 100,
    probes: async () => evidence,
    deliver: notify,
    deliveryTimeoutMs,
  })
  return { storage, sent, run }
}

test('independently confirms and recovers app and database failures without repeated notifications', async () => {
  const { storage, sent, run } = fixture()
  await run(0, checks('healthy', 'healthy'))
  await run(1, checks('failing', 'healthy'))
  assert.equal(sent.length, 0)
  await run(2, checks('failing', 'healthy'))
  await run(3, checks('failing', 'healthy'))
  await run(3, checks('failing', 'healthy'))
  assert.deepEqual(sent.map(({ id, kind }) => [id, kind]), [['rgtools', 'failed']])
  const appOutage = await readStatus(storage)
  assert.equal(appOutage.checks.find((row) => row.id === 'neon').status, 'healthy')
  assert.equal(appOutage.checks.find((row) => row.id === 'rgtools').incidentSince, new Date(start + minutes(15) + 100).toISOString())
  await run(4, checks('healthy', 'failing'))
  await run(5, checks('healthy', 'failing'))
  await run(6, checks('healthy', 'healthy'))
  await run(7, checks('healthy', 'healthy'))
  assert.deepEqual(sent.map(({ id, kind }) => [id, kind]), [
    ['rgtools', 'failed'], ['rgtools', 'recovered'], ['neon', 'failed'], ['neon', 'recovered'],
  ])
  assert.equal(sent[2].stage, 'neon-query')
  const recovered = await readStatus(storage)
  assert.equal(recovered.recentEvents[0].at, new Date(start + minutes(90) + 100).toISOString())
  assert.equal(recovered.checks.find((row) => row.id === 'neon').recoveredAt, recovered.recentEvents[0].at)
})

test('unverified credentials keep an open incident and require confirmed failures anew', async () => {
  const { storage, sent, run } = fixture()
  await run(0, checks('healthy', 'failing'))
  await run(1, checks('healthy', 'unverified'))
  await run(2, checks('healthy', 'failing'))
  assert.equal(sent.length, 0)
  await run(3, checks('healthy', 'failing'))
  await run(4, checks('healthy', 'unverified'))
  assert.equal(sent.length, 1)
  assert.equal((await readStatus(storage)).checks.find((row) => row.id === 'neon').status, 'unverified')
  await run(5, checks('healthy', 'healthy'))
  assert.deepEqual(sent.map(({ kind }) => kind), ['failed', 'recovered'])
})

test('durable pending notifications retry in order for the failed check without blocking others', async () => {
  const { storage, sent, run } = fixture()
  const interrupted = async (event) => {
    if (event.id === 'rgtools') throw Error('fixture mail provider unavailable')
    sent.push(event)
  }
  await run(0, checks('failing', 'failing'), interrupted)
  await run(1, checks('failing', 'failing'), interrupted)
  await run(2, checks('healthy', 'healthy'), interrupted)
  assert.deepEqual(sent.map(({ id, kind }) => [id, kind]), [['neon', 'failed'], ['neon', 'recovered']])
  assert.equal((await readStatus(storage)).notificationIssue, true)
  await run(2, checks('healthy', 'healthy'))
  await run(3, checks('healthy', 'healthy'))
  assert.deepEqual(sent.slice(2).map(({ id, kind }) => [id, kind]), [['rgtools', 'failed'], ['rgtools', 'recovered']])
  assert.equal((await readStatus(storage)).notificationIssue, false)
})

test('independent watchdog can detect a stopped scheduler and a failed alert transport', async () => {
  const { storage, run } = fixture()
  assert.equal(await heartbeatStatus(storage, start), 503)
  await run(0, checks('failing', 'healthy'))
  assert.equal(await heartbeatStatus(storage, start + minutes(45)), 200)
  assert.equal(await heartbeatStatus(storage, start + minutes(46)), 503)
  await run(1, checks('failing', 'healthy'), async () => { throw new Error('fixture missing mail adapter') })
  assert.equal(await heartbeatStatus(storage, start + minutes(16)), 503)
})

test('a stalled provider cannot prevent later recovery observations or discard the staged alert', async () => {
  const { storage, sent, run } = fixture()
  const neverDelivers = () => new Promise(() => {})
  await run(0, checks('failing', 'healthy'))
  await run(1, checks('failing', 'healthy'), neverDelivers, 5)
  await run(2, checks('healthy', 'healthy'), neverDelivers, 5)
  const status = await readStatus(storage)
  assert.equal(status.checks.find((row) => row.id === 'rgtools').status, 'healthy')
  assert.equal(status.recentEvents[0].kind, 'recovered')
  assert.equal(status.notificationIssue, true)
  await run(3, checks('healthy', 'healthy'))
  assert.deepEqual(sent.map(({ id, kind }) => [id, kind]), [
    ['rgtools', 'failed'], ['rgtools', 'recovered'],
  ])
})
