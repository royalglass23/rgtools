import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { probeAll, probeScheduled, PROBE_IDS } from './probes.mjs'

const fixtureDatabase = new URL('postgresql://ep-fixture-123.c-4.us-east-1.aws.neon.tech/fixture?sslmode=require')
fixtureDatabase.username = 'fixture'
fixtureDatabase.password = randomUUID()

const env = {
  RGTOOLS_READINESS_SECRET: 'fixture-readiness-not-production-opaque-token',
  R2_API_TOKEN: 'fixture-r2-not-production-opaque-token',
  R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  R2_BUCKET: 'fixture-quotes',
  NEON_PROBE_URL: fixtureDatabase.href,
}

const routeById = {
  rgtools: 'www.rgtools.co.nz/login',
  manifest: 'www.rgtools.co.nz/api/ops-dashboard/manifest',
  callback: 'www.rgtools.co.nz/api/ops-dashboard/events',
  readiness: 'www.rgtools.co.nz/api/system-health/ready',
  calculator: 'royalglass.co.nz/',
  pricing: 'www.rgtools.co.nz/api/pricing',
  viewer: 'quotes.royalglass.co.nz/privacy',
  tracker: 'track.royalglass.co.nz/track',
  r2: `api.cloudflare.com/client/v4/accounts/${env.R2_ACCOUNT_ID}/r2/buckets`,
  neon: 'api.c-4.us-east-1.aws.neon.tech/sql',
}

function fixture(overrides = {}) {
  const calls = []
  const fetcher = async (url, init) => {
    const requested = new URL(url)
    const id = Object.keys(routeById).find((id) => routeById[id] === requested.host + requested.pathname)
    assert.ok(id, 'unexpected destination')
    assert.equal(requested.protocol, 'https:')
    assert.equal(init.redirect, 'manual')
    assert.equal(init.cache, 'no-store')
    assert.ok(init.signal instanceof AbortSignal)
    const method = init.method ?? 'GET'
    assert.equal(method, ['tracker', 'callback'].includes(id) ? 'OPTIONS' : id === 'neon' ? 'POST' : 'GET')
    if (id !== 'neon') assert.equal(init.body, undefined)
    calls.push({ id, requested, init })
    if (overrides[id]) return overrides[id](init)

    switch (id) {
      case 'manifest': return Response.json({ menuItems: [{ type: 'addon', event: 'ops_dashboard_menu' }] })
      case 'callback': return new Response(null, { status: 204, headers: { allow: 'OPTIONS, POST' } })
      case 'calculator': return new Response('<button>Cost Calculator</button>')
      case 'pricing': return Response.json({ rail: 20 })
      case 'tracker': return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': 'https://quotes.royalglass.co.nz',
          'access-control-allow-methods': 'OPTIONS, POST',
          'access-control-allow-headers': 'Content-Type',
        },
      })
      case 'r2': return Response.json({ success: true, result: { buckets: [{ name: env.R2_BUCKET }] } })
      case 'neon': return Response.json({ results: [{ rows: [['1']] }] })
      default: return new Response('ok')
    }
  }
  return { fetcher, calls }
}

test('uses only fixed read operations and fetches full tracker preflight and fresh published pricing', async () => {
  const { fetcher, calls } = fixture()
  const results = await probeAll(env, fetcher)
  assert.deepEqual(results.map(({ id }) => id), PROBE_IDS)
  assert.ok(results.every(({ status }) => status === 'healthy'))
  assert.deepEqual(calls.find(({ id }) => id === 'tracker').init.headers, {
    origin: 'https://quotes.royalglass.co.nz',
    'access-control-request-method': 'POST',
    'access-control-request-headers': 'content-type',
  })
  const pricing = calls.find(({ id }) => id === 'pricing')
  assert.ok(pricing.requested.searchParams.get('health'))
  assert.equal(pricing.init.headers['cache-control'], 'no-cache')
  assert.equal(calls.find(({ id }) => id === 'readiness').init.headers.authorization, `Bearer ${env.RGTOOLS_READINESS_SECRET}`)
  const r2 = calls.find(({ id }) => id === 'r2')
  assert.equal(r2.init.headers.authorization, `Bearer ${env.R2_API_TOKEN}`)
  assert.equal(r2.requested.searchParams.get('name_contains'), env.R2_BUCKET)
  assert.equal(r2.requested.searchParams.get('per_page'), '100')
  const neon = calls.find(({ id }) => id === 'neon').init
  assert.equal(neon.headers['neon-connection-string'], env.NEON_PROBE_URL)
  assert.equal(neon.headers['neon-batch-read-only'], 'true')
  assert.deepEqual(JSON.parse(neon.body), { queries: [{ query: 'SELECT 1', params: [] }] })
})

test('RGTools unreachable does not prevent the independent Neon and website checks', async () => {
  function offline() {
    throw new Error('fixture private error')
  }
  const { fetcher } = fixture({ rgtools: offline, readiness: offline, pricing: offline })
  const results = await probeAll(env, fetcher)
  assert.deepEqual(results.filter(({ status }) => status === 'failing').map(({ id }) => id), ['rgtools', 'readiness', 'pricing'])
  assert.equal(results.find(({ id }) => id === 'neon').status, 'healthy')
  assert.equal(results.find(({ id }) => id === 'calculator').status, 'healthy')
  assert.ok(!JSON.stringify(results).includes('fixture private error'))
})

test('scheduled rounds query Neon, pricing and readiness only at the top of the hour', async () => {
  for (const minute of [0, 15, 30, 45]) {
    const { fetcher, calls } = fixture()
    const results = await probeScheduled(env, Date.UTC(2026, 5, 1, 0, minute), fetcher)
    const expected = minute === 0 ? PROBE_IDS : ['rgtools', 'servicem8-launch', 'calculator', 'viewer', 'tracker', 'r2']
    assert.deepEqual(results.map(({ id }) => id), expected)
    assert.deepEqual(calls.map(({ id }) => id).sort(), expected.flatMap((id) => id === 'servicem8-launch' ? ['manifest', 'callback'] : [id]).sort())
  }
})

test('the ServiceM8 preflight isolates manifest, menu and callback faults without sending a launch', async () => {
  const cases = [
    ['servicem8-manifest', { manifest: () => new Response(null, { status: 503 }) }, ['manifest']],
    ['servicem8-manifest', { manifest: () => new Response('<html>Unavailable</html>') }, ['manifest']],
    ['servicem8-menu', { manifest: () => Response.json({ menuItems: [{ type: 'addon', event: 'different_event' }] }) }, ['manifest']],
    ['servicem8-callback', { callback: () => new Response(null, { status: 204, headers: { allow: 'GET, OPTIONS' } }) }, ['manifest', 'callback']],
    ['servicem8-callback', { callback: () => { throw new Error('fixture timeout') } }, ['manifest', 'callback']],
  ]
  for (const [stage, overrides, expectedRequests] of cases) {
    const { fetcher, calls } = fixture(overrides)
    assert.deepEqual(await probeAll(env, fetcher, ['servicem8-launch']), [{ id: 'servicem8-launch', stage, status: 'failing' }])
    assert.deepEqual(calls.map(({ id }) => id), expectedRequests)
    assert.ok(calls.every(({ init }) => init.body === undefined && init.headers === undefined))
  }
})

test('a redirect is reported at the original probe without following its location', async () => {
  const redirected = () => new Response(null, { status: 302, headers: { location: 'https://unapproved.example/' } })
  const { fetcher, calls } = fixture({ readiness: redirected, neon: redirected })
  const results = await probeAll(env, fetcher)
  assert.deepEqual(results.filter(({ status }) => status === 'failing').map(({ stage }) => stage), [
    'readiness-http', 'neon-query',
  ])
  assert.equal(calls.length, PROBE_IDS.length + 1)
})

test('Neon down does not mark the RGTools login endpoint unavailable', async () => {
  const { fetcher } = fixture({
    neon: () => new Response('fixture database outage', { status: 503 }),
    readiness: () => new Response(null, { status: 503 }),
    pricing: () => new Response(null, { status: 503 }),
  })
  const results = await probeAll(env, fetcher)
  assert.deepEqual(results.filter(({ status }) => status === 'failing').map(({ id, stage }) => [id, stage]), [
    ['readiness', 'readiness-http'],
    ['pricing', 'pricing-read'],
    ['neon', 'neon-query'],
  ])
  assert.equal(results.find(({ id }) => id === 'rgtools').status, 'healthy')
})

test('missing and rejected credentials have a different outcome from service failure', async () => {
  const missing = fixture()
  const invalidDsn = new URL(fixtureDatabase)
  invalidDsn.hostname += '.example.com'
  const unconfigured = await probeAll({ NEON_PROBE_URL: invalidDsn.href }, missing.fetcher)
  assert.deepEqual(unconfigured.filter(({ status }) => status === 'unverified').map(({ stage }) => stage), [
    'readiness-config', 'r2-config', 'neon-config',
  ])
  assert.ok(missing.calls.every(({ id }) => !['readiness', 'r2', 'neon'].includes(id)))

  const rejected = fixture({
    readiness: () => new Response(null, { status: 401 }),
    r2: () => new Response(null, { status: 403 }),
    neon: () => Response.json({ code: '28P01', message: 'fixture private auth message' }, { status: 400 }),
  })
  const denied = await probeAll(env, rejected.fetcher)
  assert.deepEqual(denied.filter(({ status }) => status === 'unverified').map(({ stage }) => stage), [
    'readiness-access', 'r2-access', 'neon-access',
  ])
  assert.ok(!JSON.stringify(denied).includes('fixture private auth message'))
})

test('a blocked tracker preflight or wrong content cannot give a healthy result', async () => {
  const { fetcher } = fixture({
    tracker: () => new Response(null, {
      status: 204,
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET' },
    }),
    calculator: () => new Response('Generic site page'),
    pricing: () => Response.json({}),
    r2: () => Response.json({ success: true, result: { buckets: [{ name: 'wrong-bucket' }] } }),
    neon: () => Response.json({ results: [{ rows: [] }] }),
  })
  const results = await probeAll(env, fetcher)
  assert.deepEqual(results.filter(({ status }) => status === 'failing').map(({ stage }) => stage), [
    'calculator-page', 'pricing-read', 'tracker-http', 'r2-bucket', 'neon-query',
  ])
})

test('tracker preflight must allow the exact uppercase POST method', async () => {
  const { fetcher } = fixture({
    tracker: () => new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'OPTIONS, post',
        'access-control-allow-headers': 'Content-Type',
      },
    }),
  })
  assert.deepEqual((await probeAll(env, fetcher)).find(({ id }) => id === 'tracker'), {
    id: 'tracker', stage: 'tracker-http', status: 'failing',
  })
})

test('R2 requires the exact bucket name and reports incomplete metadata separately from a confirmed missing bucket', async () => {
  const samePrefix = { name: `${env.R2_BUCKET}-archive` }
  const incomplete = [
    { success: true, result: { buckets: [samePrefix] }, result_info: { cursor: 'next-page' } },
    { success: true, result: { buckets: [{ storage_class: 'Standard' }] } },
    { success: true, result: {} },
  ]
  for (const payload of incomplete) {
    const { fetcher } = fixture({ r2: () => Response.json(payload) })
    assert.deepEqual((await probeAll(env, fetcher)).find(({ id }) => id === 'r2'), {
      id: 'r2', stage: 'r2-config', status: 'unverified',
    })
  }

  const { fetcher } = fixture({
    r2: () => Response.json({ success: true, result: { buckets: [samePrefix] }, result_info: { total_count: 999 } }),
  })
  assert.deepEqual((await probeAll(env, fetcher)).find(({ id }) => id === 'r2'), {
    id: 'r2', stage: 'r2-bucket', status: 'failing',
  })
})
