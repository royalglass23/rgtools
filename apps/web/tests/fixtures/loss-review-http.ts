// HTTP acceptance against a built local Next app, with fictional records only.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcryptjs'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { users } from '@rgtools/db/schema'
import { parseSavedPacket } from '@/modules/loss-review/adapter'
import { emptyReviewValues, type SaveDecisionInput } from '@/modules/loss-review/domain'
import { importLossReviewPacket, readLossReviewCase } from '@/modules/loss-review/repository'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const web = path.join(root, 'apps/web'), evidence = path.join(root, 'tmp/rg410')
const base = 'http://127.0.0.1:3060'
const expectedUrl = 'postgresql://rg410@127.0.0.1:55450/rg410_loss_review?sslmode=disable'
async function main() {
  if (process.env.DATABASE_URL !== expectedUrl || process.env.RG410_TEST_DATABASE_URL !== expectedUrl) throw new Error('Exact owned fixture required')
  const sentinel = process.env.RG410_TEST_DATABASE_SENTINEL
  if (!sentinel || !/^[a-f0-9]{64}$/.test(sentinel)) throw new Error('Fixture sentinel missing')
  const password = randomBytes(24).toString('hex'), passwordHash = await bcrypt.hash(password, 10)
  const adminId = randomUUID(), staffId = randomUUID(), marker = randomUUID().slice(0, 8)
  const adminName = `rg410-admin-${marker}`, staffName = `rg410-staff-${marker}`
  await db.transaction(async tx => {
    const proof = await tx.execute(sql`SELECT current_database() AS database, current_user AS role, host(inet_server_addr()) AS host, inet_server_port() AS port, sentinel FROM rgtools_e2e.database_sentinel WHERE id=1`)
    const row = proof.rows[0]
    assert.equal(row?.database, 'rg410_loss_review'); assert.equal(row.role, 'rg410')
    assert.equal(row.host, '127.0.0.1'); assert.equal(row.port, 55450); assert.equal(row.sentinel, sentinel)
    await tx.insert(users).values([{ id: adminId, username: adminName, passwordHash, role: 'admin' }, { id: staffId, username: staffName, passwordHash, role: 'staff' }])
  })
  const jobUuid = randomUUID(), jobNumber = `SYN-HTTP-${marker}`
  const statement = 'We chose another supplier because their price was lower.'
  const sourceId = 'fictional-http-note'
  const suggestion = { ...emptyReviewValues(), outcome: 'Lost', clientReason: 'Price / budget', explanation: statement, evidenceBasis: 'Client-confirmed', sourceAndDate: `${sourceId} / 2026-12-01` }
  const raw = { schema_version: 1, source_as_of: '2026-12-01', send_enabled: false, live_changes_enabled: false, reminders: 'On hold', queued_messages: [], rows: [{ jobNumber,
    confirmed: { jobNumber, ...emptyReviewValues() }, suggestion,
    evidence: [{ jobNumber, sourceId, evidenceDate: '2026-12-01', basis: 'Client-confirmed', text: statement, synthetic: true }], uncertainty: ['Fictional HTTP acceptance only'] }] }
  const board6 = { sourceAsOf: '2026-11-25', tables: [{
    heads: ['Job#', 'Customer', 'Address', 'Value', 'Lost on', 'Admin effort', 'Customer contacts', 'Our contacts', 'Recorded reason / evidence', 'Review step'],
    rows: [[jobNumber, `Fictional Board customer ${marker}`, 'Fictional Board address', '$4,104', '24 Nov', '12 d open · 3 notes · rec n/a', 'C 0 / E 1 / S n/a', 'n/a', 'Recorded Board note — unverified', 'Source review required']], ids: [[jobNumber]],
  }] }
  await importLossReviewPacket(parseSavedPacket(raw, { cases: [{ uuid: jobUuid, job_number: jobNumber }], board6 }, { sourceReference: 'Synthetic HTTP fixture', coverage: 'Fictional notes only' }), { id: adminId, name: adminName })
  const log = openSync(path.join(evidence, 'http-app.log'), 'w')
  const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3060'], { cwd: web, env: { ...process.env, NODE_ENV: 'production' }, windowsHide: true, stdio: ['ignore', log, log] })
  const cookies = new Map<string, string>()
  async function request(url: string, options: RequestInit = {}) {
    const response = await fetch(base + url, { ...options, redirect: 'manual', headers: { Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '), ...options.headers } })
    for (const item of response.headers.getSetCookie()) {
      const pair = item.split(';')[0], equals = pair.indexOf('=')
      cookies.set(pair.slice(0, equals), pair.slice(equals + 1))
    }
    return response
  }
  async function login(username: string) {
    cookies.clear()
    const csrf = await (await request('/api/auth/csrf')).json() as { csrfToken: string }
    assert.ok(csrf.csrfToken)
    const response = await request('/api/auth/callback/credentials', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base }, body: new URLSearchParams({ csrfToken: csrf.csrfToken, username, password, callbackUrl: `${base}/dashboard/loss-review` }) })
    assert.equal(response.status, 302)
    assert.ok([...cookies.keys()].some(key => key.includes('session-token')), 'Login must issue a session')
  }
  try {
    const readyBy = Date.now() + 45000
    while (true) {
      try { if ((await fetch(`${base}/api/auth/csrf`)).status < 500) break } catch { /* wait for this owned process */ }
      if (app.exitCode !== null || Date.now() > readyBy) throw new Error('Owned Next fixture did not start; inspect tmp/rg410/http-app.log')
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    const detailPath = `/dashboard/loss-review/${jobUuid}`
    const anonymous = await request(detailPath)
    assert.ok([302, 303, 307].includes(anonymous.status)); assert.ok(anonymous.headers.get('location')?.includes('/login'))
    await login(staffName)
    const staff = await request(detailPath), staffBody = await staff.text()
    // loading.tsx can flush before an App Router permission redirect. In that case
    // Next sends a 200 stream containing its redirect instruction instead of a 307.
    const staffRedirect = [302, 303, 307].includes(staff.status)
      ? staff.headers.get('location')?.includes('denied=loss-review')
      : staff.status === 200 && staffBody.includes('NEXT_REDIRECT;replace;/?denied=loss-review;')
    assert.ok(staffRedirect, `Expected explicit staff denial; received HTTP ${staff.status}`)
    for (const privateValue of [jobNumber, sourceId, statement, `Fictional Board customer ${marker}`]) assert.ok(!staffBody.includes(privateValue), 'Denied response must not contain private case data')
    await login(adminName)
    const queue = await request(`/dashboard/loss-review?q=${jobNumber}`)
    assert.equal(queue.status, 200); const listHtml = await queue.text()
    for (const label of ['Loss review', 'Suggested reason', 'Confirmed reason', jobNumber, 'Reminders on hold']) assert.ok(listHtml.includes(label), `Queue missing ${label}`)
    assert.deepEqual([...listHtml.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map(match => match[1]), ['Job#', 'Customer', 'Address', 'Value', 'Lost on', 'Admin effort', 'Customer contacts', 'Our contacts', 'Recorded reason / evidence', 'Review step'])
    assert.ok(listHtml.includes('$4,104')); assert.ok(listHtml.includes(`Fictional Board customer ${marker}`))
    const detail = await request(detailPath)
    assert.equal(detail.status, 200); const detailHtml = await detail.text()
    for (const label of ['Unreviewed suggestion', 'Price / budget', sourceId, '2026-12-01']) assert.ok(detailHtml.includes(label), `Detail missing ${label}`)
    const manifest = JSON.parse(readFileSync(path.join(web, '.next/server/server-reference-manifest.json'), 'utf8')) as { node: Record<string, { exportedName?: string; filename?: string }> }
    const actionId = Object.entries(manifest.node).find(([, value]) => value.exportedName === 'saveLossReviewAction' && value.filename?.includes('loss-review'))?.[0]
    assert.ok(actionId, 'Built server action must be registered')
    const original = await readLossReviewCase(jobUuid)
    assert.ok(original?.suggestion)
    const input: SaveDecisionInput = { jobUuid, expectedRevision: 0, expectedSnapshotId: original.snapshotId, requestId: randomUUID(), action: 'confirm', values: original.suggestion, evidenceIds: [sourceId], explanation: '', acknowledgedEvidence: true }
    const submit = () => request(detailPath, { method: 'POST', headers: { 'Next-Action': actionId, 'Content-Type': 'text/plain;charset=UTF-8', Origin: base }, body: JSON.stringify([input]) })
    const saved = await submit(), savedBody = await saved.text()
    assert.equal(saved.status, 200); assert.match(savedBody, /"ok":true/)
    assert.equal((await readLossReviewCase(jobUuid))?.decision?.values.clientReason, 'Price / budget')
    const retry = await submit(); assert.equal(retry.status, 200)
    assert.equal((await readLossReviewCase(jobUuid))?.history.length, 1)
    await login(staffName)
    const denied = await submit(), deniedBody = await denied.text()
    assert.equal(denied.status, 200); assert.match(deniedBody, /"ok":false/)
    assert.equal((await readLossReviewCase(jobUuid))?.history.length, 1)
    const result = { fictional: true, anonymousDenied: true, staffPageDenied: true, adminQueueAndEvidenceRendered: true, authenticatedConfirmSaved: true, retryDeduplicated: true, staffActionDenied: true, browserUsed: false }
    writeFileSync(path.join(evidence, 'http-acceptance.json'), JSON.stringify(result, null, 2))
    console.log('HTTP acceptance PASS: anonymous/staff denied; admin queue/evidence, Confirm, retry and action authorization verified.')
  } finally {
    if (app.exitCode === null) { app.kill(); await new Promise(resolve => app.once('exit', resolve)) }
    closeSync(log)
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
