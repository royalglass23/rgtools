// Real local HTTP: fictional Kanban delivery, authenticated review, then source refresh.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcryptjs'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { users } from '@rgtools/db/schema'
import { board6Fixture } from '@/modules/kanban/__tests__/board6-fixture'
import { readLossReviewCase } from '@/modules/loss-review/repository'
import type { SaveDecisionInput } from '@/modules/loss-review/domain'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const web = path.join(root, 'apps/web'), evidence = path.join(root, 'tmp/rg411')
const base = 'http://127.0.0.1:3060'
const expectedUrl = 'postgresql://rg410@127.0.0.1:55450/rg410_loss_review?sslmode=disable'
async function main() {
  if (process.env.DATABASE_URL !== expectedUrl || process.env.RG410_TEST_DATABASE_URL !== expectedUrl) throw new Error('Exact owned fixture required')
  const sentinel = process.env.RG410_TEST_DATABASE_SENTINEL, secret = process.env.KANBAN_PUBLISH_SECRET
  if (!sentinel || !/^[a-f0-9]{64}$/.test(sentinel) || !secret || secret.length < 32) throw new Error('Fixture identity or fictional secret missing')
  const password = randomBytes(24).toString('hex'), passwordHash = await bcrypt.hash(password, 10)
  const adminId = randomUUID(), staffId = randomUUID(), marker = randomUUID().slice(0, 8)
  const adminName = `rg411-admin-${marker}`, staffName = `rg411-staff-${marker}`
  await db.transaction(async tx => {
    const proof = await tx.execute(sql`SELECT current_database() AS database, current_user AS role, host(inet_server_addr()) AS host, inet_server_port() AS port, sentinel FROM rgtools_e2e.database_sentinel WHERE id=1`)
    const row = proof.rows[0]
    assert.equal(row?.database, 'rg410_loss_review'); assert.equal(row.role, 'rg410')
    assert.equal(row.host, '127.0.0.1'); assert.equal(row.port, 55450); assert.equal(row.sentinel, sentinel)
    await tx.insert(users).values([{ id: adminId, username: adminName, passwordHash, role: 'admin' }, { id: staffId, username: staffName, passwordHash, role: 'staff' }])
  })
  const packet = board6Fixture(), jobUuid = randomUUID(), jobNumber = `SYN-411-HTTP-${marker}`
  packet.publicationId = randomUUID(); packet.cases[0].jobUuid = jobUuid
  packet.cases[0].jobNumber = jobNumber; packet.cases[0].board6[0] = jobNumber
  mkdirSync(evidence, { recursive: true })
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
    assert.ok([...cookies.keys()].some(key => key.includes('session-token')))
  }
  const publish = (value: unknown, token = secret) => fetch(`${base}/api/kanban/publish`, { method: 'POST', redirect: 'manual', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
  try {
    const readyBy = Date.now() + 45000
    while (true) {
      try { if ((await fetch(`${base}/api/auth/csrf`)).status < 500) break } catch { /* wait for this owned process */ }
      if (app.exitCode !== null || Date.now() > readyBy) throw new Error('Owned Next fixture did not start; inspect tmp/rg411/http-app.log')
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    assert.equal((await publish(packet, 'wrong-secret')).status, 401)
    const accepted = await publish(packet); assert.equal(accepted.status, 200)
    assert.deepEqual(await accepted.json(), { outcome: 'published', publicationId: packet.publicationId, duplicate: false })
    const retry = await publish(packet); assert.equal(retry.status, 200)
    assert.equal((await retry.json() as { duplicate: boolean }).duplicate, true)
    const detailPath = `/dashboard/loss-review/${jobUuid}`
    const anonymous = await request(detailPath)
    assert.ok([302, 303, 307].includes(anonymous.status)); assert.ok(anonymous.headers.get('location')?.includes('/login'))
    await login(adminName)
    const queue = await request(`/dashboard/loss-review?q=${jobNumber}`)
    assert.equal(queue.status, 200); const listHtml = await queue.text()
    assert.deepEqual([...listHtml.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map(match => match[1]), ['Job#', 'Customer', 'Address', 'Value', 'Lost on', 'Admin effort', 'Customer contacts', 'Our contacts', 'Recorded reason / evidence', 'Review step'])
    for (const label of [jobNumber, '$4,110', 'Fictional feed customer', 'Suggested reason', 'Confirmed reason', 'Reminders on hold', 'Kanban']) assert.ok(listHtml.includes(label), `Queue missing ${label}`)
    const detail = await request(detailPath); assert.equal(detail.status, 200)
    const detailHtml = await detail.text()
    for (const label of ['Unreviewed suggestion', 'Price / budget', 'fictional-feed-note', '2026-11-30']) assert.ok(detailHtml.includes(label), `Detail missing ${label}`)
    const manifest = JSON.parse(readFileSync(path.join(web, '.next/server/server-reference-manifest.json'), 'utf8')) as { node: Record<string, { exportedName?: string; filename?: string }> }
    const actionId = Object.entries(manifest.node).find(([, value]) => value.exportedName === 'saveLossReviewAction' && value.filename?.includes('loss-review'))?.[0]
    assert.ok(actionId)
    const original = await readLossReviewCase(jobUuid); assert.ok(original?.suggestion)
    assert.equal(original.sourceKind, 'kanban-bot'); assert.equal(original.decision, null)
    const input: SaveDecisionInput = { jobUuid, expectedRevision: 0, expectedSnapshotId: original.snapshotId, requestId: randomUUID(), action: 'confirm', values: original.suggestion, evidenceIds: ['fictional-feed-note'], explanation: '', acknowledgedEvidence: true }
    const submit = () => request(detailPath, { method: 'POST', headers: { 'Next-Action': actionId, 'Content-Type': 'text/plain;charset=UTF-8', Origin: base }, body: JSON.stringify([input]) })
    const saved = await submit(); assert.equal(saved.status, 200); assert.match(await saved.text(), /"ok":true/)
    const before = await readLossReviewCase(jobUuid); assert.equal(before?.decision?.values.clientReason, 'Price / budget')
    const changed = structuredClone(packet); changed.publicationId = randomUUID()
    changed.sourceAsOf = '2026-12-01T00:02:00.000Z'; changed.generatedAt = '2026-12-01T00:03:00.000Z'
    changed.cases[0].board6[3] = '$5,000'; changed.cases[0].evidence[0].text = 'We chose another supplier.'
    const updated = await publish(changed); assert.equal(updated.status, 200)
    const after = await readLossReviewCase(jobUuid)
    assert.deepEqual(after?.decision, before?.decision); assert.deepEqual(after?.history, before?.history)
    assert.equal(after?.needsRereview, true)
    const refreshed = await request(detailPath); const refreshedHtml = await refreshed.text()
    for (const label of ['Price / budget', 'Chose another supplier']) assert.ok(refreshedHtml.includes(label), `Updated detail missing ${label}`)
    const updatedQueue = await request(`/dashboard/loss-review?q=${jobNumber}`)
    assert.equal(updatedQueue.status, 200); assert.ok((await updatedQueue.text()).includes('$5,000'))
    await login(staffName)
    const staff = await request(detailPath), staffBody = await staff.text()
    const staffRedirect = [302, 303, 307].includes(staff.status)
      ? staff.headers.get('location')?.includes('denied=loss-review')
      : staff.status === 200 && staffBody.includes('NEXT_REDIRECT;replace;/?denied=loss-review;')
    assert.ok(staffRedirect, `Expected staff denial; received ${staff.status}`)
    for (const privateValue of [jobNumber, 'fictional-feed-note', 'Fictional feed customer']) assert.ok(!staffBody.includes(privateValue))
    const denied = await submit(); assert.equal(denied.status, 200); assert.match(await denied.text(), /"ok":false/)
    assert.equal((await readLossReviewCase(jobUuid))?.history.length, 1)
    const result = { fictional: true, authenticatedPublisherAccepted: true, unauthorizedPublisherDenied: true, retryDeduplicated: true, exactBoardColumnsRendered: true, adminConfirmSaved: true, republishPreservedHumanDecision: true, updatedSourceRendered: true, anonymousAndStaffDenied: true, browserUsed: false }
    writeFileSync(path.join(evidence, 'http-acceptance.json'), JSON.stringify(result, null, 2))
    console.log('RG411 HTTP acceptance PASS: publisher → exact Board 6 columns → human Confirm → newer source preserved decision; unauthorized access denied.')
  } finally {
    if (app.exitCode === null) { app.kill(); await new Promise(resolve => app.once('exit', resolve)) }
    closeSync(log)
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
