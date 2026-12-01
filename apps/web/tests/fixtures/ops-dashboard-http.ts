// Real loopback HTTP and owned PostgreSQL only; no browser or ServiceM8 requests.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { users } from '@rgtools/db/schema'
import { board6Fixture } from '@/modules/kanban/__tests__/board6-fixture'
import { publicationFixture } from '@/modules/kanban/__tests__/publication-fixture'
import { readLossReviewCase } from '@/modules/loss-review/repository'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const web = path.join(root, 'apps/web'), evidence = path.join(root, 'tmp/ops-dashboard')
const base = 'http://127.0.0.1:3060', publicOrigin = 'https://rgtools-git-dev-royalglass-debugs-projects.vercel.app'
const expectedUrl = 'postgresql://rg410@127.0.0.1:55450/rg410_loss_review?sslmode=disable'
const { JSDOM } = createRequire(import.meta.url)('jsdom')
const document = (html: string): Document => new JSDOM(html).window.document

async function main() {
  if (process.env.DATABASE_URL !== expectedUrl || process.env.RG410_TEST_DATABASE_URL !== expectedUrl) throw new Error('Exact owned fixture required')
  const sentinel = process.env.RG410_TEST_DATABASE_SENTINEL, publishSecret = process.env.KANBAN_PUBLISH_SECRET
  if (!sentinel || !/^[a-f0-9]{64}$/.test(sentinel) || !publishSecret) throw new Error('Fixture identity missing')
  const adminId = randomUUID(), staffId = randomUUID(), linkedStaff = randomUUID(), restrictedStaff = randomUUID(), accountUuid = randomUUID()
  const appSecret = randomBytes(32).toString('hex'), marker = randomUUID().slice(0, 8)
  await db.transaction(async tx => {
    const proof = await tx.execute(sql`SELECT current_database() AS database, current_user AS role, host(inet_server_addr()) AS host, inet_server_port() AS port, sentinel FROM rgtools_e2e.database_sentinel WHERE id=1`)
    const row = proof.rows[0]
    if (row?.database !== 'rg410_loss_review' || row.role !== 'rg410' || row.host !== '127.0.0.1' || row.port !== 55450 || row.sentinel !== sentinel) throw new Error('Refusing fixture mutation')
    await tx.insert(users).values([
      { id: adminId, username: `ops-fictional-admin-${marker}`, passwordHash: 'not-a-login-password', role: 'admin', servicem8StaffUuid: linkedStaff },
      { id: staffId, username: `ops-fictional-staff-${marker}`, passwordHash: 'not-a-login-password', role: 'staff', servicem8StaffUuid: restrictedStaff },
    ])
  })
  const packet = { ...board6Fixture(), publicationId: randomUUID(), sourceAsOf: new Date(Date.now() - 3000).toISOString(), generatedAt: new Date(Date.now() - 2000).toISOString() }
  const jobUuid = randomUUID(), number = `OPS-FICTIONAL-${marker}`
  packet.cases[0].jobUuid = jobUuid; packet.cases[0].jobNumber = number; packet.cases[0].board6[0] = number
  const workOrders = { ...publicationFixture(), publicationId: randomUUID(), sourceAsOf: packet.sourceAsOf, generatedAt: packet.generatedAt }
  mkdirSync(evidence, { recursive: true })
  const log = openSync(path.join(evidence, 'http-app.log'), 'w')
  const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3060'], {
    cwd: web, windowsHide: true, stdio: ['ignore', log, log],
    env: { ...process.env, NODE_ENV: 'production', OPS_DASHBOARD_ENABLED: 'true', OPS_DASHBOARD_APP_SECRET: appSecret, OPS_DASHBOARD_ACCOUNT_UUID: accountUuid, OPS_DASHBOARD_BASE_URL: publicOrigin, OPS_DASHBOARD_APP_ID: 'fictional-ops-app' },
  })
  const request = (route: string, options: RequestInit = {}) => fetch(base + route, { ...options, redirect: 'manual' })
  function token(staff = linkedStaff, jti = randomUUID(), age = 0, eventName = 'ops_dashboard_menu', job?: string) {
    const claims = { eventVersion: '1.0', eventName, eventArgs: job ? { jobUUID: job } : [], auth: { accountUUID: accountUuid, staffUUID: staff }, iat: Math.floor(Date.now() / 1000) - age, jti }
    const body = [{ alg: 'HS256', typ: 'JWT' }, claims].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')
    return body + '.' + createHmac('sha256', appSecret).update(body).digest('base64url')
  }
  const launch = (jwt = token()) => request('/api/ops-dashboard/events', { method: 'POST', headers: { 'Content-Type': 'application/jwt' }, body: jwt })
  const publish = (value: unknown) => request('/api/kanban/publish', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${publishSecret}` }, body: JSON.stringify(value) })
  function findForm(html: string, selector: (form: HTMLFormElement) => boolean) {
    const form = [...document(html).forms].find(selector)
    assert.ok(form, 'Expected native form')
    const action = new URL(form.getAttribute('action')!)
    assert.equal(action.origin, publicOrigin); assert.equal(action.pathname, '/api/ops-dashboard/view'); assert.equal(action.search, '')
    const values = new URLSearchParams()
    for (const element of form.elements) {
      const field = element as HTMLInputElement
      if (!field.name || field.disabled || (field.type === 'checkbox' || field.type === 'radio') && !field.checked) continue
      values.append(field.name, field.value)
    }
    return values
  }
  const view = async (body: URLSearchParams) => request('/api/ops-dashboard/view', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
  const targetView = (value: string) => (form: HTMLFormElement) => form.querySelector(`input[name="view"][value="${value}"]`) !== null
  try {
    const readyBy = Date.now() + 45000
    while (true) {
      try { if ((await request('/api/auth/csrf')).status < 500) break } catch { /* owned server is starting */ }
      if (app.exitCode !== null || Date.now() > readyBy) throw new Error('Owned Next fixture failed to start; inspect tmp/ops-dashboard/http-app.log')
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    const manifest = await request('/api/ops-dashboard/manifest'); assert.equal(manifest.status, 200)
    const declared = await manifest.json() as { name: string; menuItems: unknown[]; actions: unknown[] }
    assert.equal(declared.name, 'Ops Dashboard'); assert.equal(declared.menuItems.length, 1); assert.equal(declared.actions.length, 1)
    assert.equal((await request('/favicon-royalglass.png')).status, 200)
    assert.equal((await publish(workOrders)).status, 200); assert.equal((await publish(packet)).status, 200)
    assert.equal((await launch('invalid.signature.token')).status, 403)
    assert.equal((await launch(token(restrictedStaff))).status, 403)
    assert.equal((await launch(token(randomUUID()))).status, 403)
    assert.equal((await launch(token(linkedStaff, randomUUID(), 600))).status, 403)
    const signed = token(), opened = await launch(signed); assert.equal(opened.status, 200)
    assert.equal((await launch(signed)).status, 409)
    const home = (await opened.json() as { eventResponse: string }).eventResponse
    assert.equal(document(home).querySelector('h1')?.textContent, 'Ops Dashboard')
    assert.deepEqual([...document(home).querySelectorAll('main button')].map(button => button.textContent), ['Work Orders', 'Loss Review'])
    const mixedMenu = await launch(token(linkedStaff, randomUUID(), 0, 'OpS_DaShBoArD_MeNu'))
    assert.equal(mixedMenu.status, 200)
    const mixedJob = await launch(token(linkedStaff, randomUUID(), 0, 'OpS_LoSs_ReViEw', jobUuid))
    assert.equal(mixedJob.status, 200)
    assert.match((await mixedJob.json() as { eventResponse: string }).eventResponse, new RegExp(number))
    const workResponse = await view(findForm(home, targetView('work-orders'))); assert.equal(workResponse.status, 200)
    const workHtml = await workResponse.text()
    const firstSourceRow = document(workHtml).querySelector('table[aria-label="Every work order"] tbody tr')
    assert.deepEqual([...firstSourceRow!.querySelectorAll('.source-text')].map(cell => cell.textContent), workOrders.tables.jobs[0].cells)
    const listResponse = await view(findForm(home, targetView('loss-review'))); assert.equal(listResponse.status, 200)
    const listSearch = findForm(await listResponse.text(), form => form.querySelector('input[name=q]') !== null)
    listSearch.set('q', number)
    const filtered = await view(listSearch); assert.equal(filtered.status, 200)
    const detailRequest = findForm(await filtered.text(), targetView('loss-detail'))
    assert.equal(detailRequest.get('jobUuid'), jobUuid)
    const detail = await view(detailRequest); assert.equal(detail.status, 200)
    const detailHtml = await detail.text()
    const exact = document(detailHtml).querySelector('table[aria-label="Original Board 6 source row"] tbody tr')
    assert.deepEqual([...exact!.querySelectorAll('td')].map(cell => cell.textContent), packet.cases[0].board6)
    const confirm = findForm(detailHtml, form => form.querySelector('input[name=action][value=confirm]') !== null)
    confirm.set('evidenceId', 'fictional-feed-note'); confirm.set('acknowledgedEvidence', 'on')
    const preview = await view(confirm); assert.equal(preview.status, 200)
    assert.equal((await readLossReviewCase(jobUuid))?.decision, null)
    const save = findForm(await preview.text(), form => form.querySelector('input[name=command][value=save]') !== null)
    assert.deepEqual([...save.keys()].sort(), ['command', 'previewToken', 'session'])
    const saved = await view(save); assert.equal(saved.status, 200); assert.match(await saved.text(), /Decision saved/)
    const retried = await view(save); assert.equal(retried.status, 200)
    const reviewed = await readLossReviewCase(jobUuid)
    assert.equal(reviewed?.history.length, 1); assert.equal(reviewed.decision?.actorId, adminId)
    const originalDecision = JSON.stringify(reviewed.decision)
    const newer = structuredClone(packet); newer.publicationId = randomUUID()
    newer.sourceAsOf = new Date(Date.now() + 100).toISOString(); newer.generatedAt = new Date(Date.now() + 200).toISOString()
    newer.cases[0].board6[3] = '$5,000'; newer.cases[0].evidence[0].text = 'We selected another supplier.'
    assert.equal((await publish(newer)).status, 200)
    const refreshed = await readLossReviewCase(jobUuid)
    assert.equal(JSON.stringify(refreshed?.decision), originalDecision); assert.equal(refreshed?.history.length, 1)
    assert.equal(refreshed?.board6?.cells[3], '$5,000'); assert.equal(refreshed?.needsRereview, true)
    await db.update(users).set({ role: 'staff' }).where(eq(users.id, adminId))
    assert.equal((await view(findForm(home, targetView('work-orders')))).status, 403)
    const result = { fictional: true, browserUsed: false, serviceM8Requests: 0, oneAddonTwoDashboards: true, verifiedStaffLaunch: true,
      roleAndReplayDenied: true, exactWorkOrdersAndBoard6Cells: true, previewBeforeSave: true, humanDecisionSavedOnce: true,
      updatedSourcePreservedDecision: true, noCredentialsLoginRequiredForEmbeddedStaff: true, mixedCaseMenuAndJobEvents: true }
    writeFileSync(path.join(evidence, 'http-acceptance.json'), JSON.stringify(result, null, 2))
    console.log('RG412 HTTP acceptance PASS: signed ServiceM8 launch -> Ops Dashboard -> both source dashboards -> preview/Confirm -> idempotent save -> refreshed source preserves decision; demoted staff denied.')
  } finally {
    if (app.exitCode === null) { app.kill(); await new Promise(resolve => app.once('exit', resolve)) }
    closeSync(log)
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
