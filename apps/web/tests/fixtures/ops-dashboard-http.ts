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
  workOrders.tables.jobs = Array.from({ length: 6 }, (_, index) => ({ id: `fictional-work-${index}`, cells: [...workOrders.tables.jobs[0].cells] }))
  workOrders.tables.products = Array.from({ length: 6 }, (_, index) => ({ id: `fictional-product-${index}`, cells: [...workOrders.tables.products[0].cells] }))
  for (let index = 1; index < 6; index++) {
    workOrders.tables.jobs[index].cells[0] = `HTTP-FICTIONAL-${index}`
    workOrders.tables.products[index].cells[0] = `HTTP-FICTIONAL-${index}\nFictional Customer\nExample Road`
  }
  mkdirSync(evidence, { recursive: true })
  const log = openSync(path.join(evidence, 'http-app.log'), 'w')
  const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3060'], {
    cwd: web, windowsHide: true, stdio: ['ignore', log, log],
    env: { ...process.env, NODE_ENV: 'production', OPS_DASHBOARD_ENABLED: 'true', OPS_DASHBOARD_APP_SECRET: appSecret, OPS_DASHBOARD_ACCOUNT_UUID: accountUuid, OPS_DASHBOARD_BASE_URL: publicOrigin, OPS_DASHBOARD_APP_ID: 'fictional-ops-app', KANBAN_BOT_WEBHOOK_URL: '' },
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
    assert.equal(declared.name, 'RGTools'); assert.equal(declared.menuItems.length, 1); assert.equal(declared.actions.length, 1)
    assert.equal((await request('/favicon-royalglass.png')).status, 200)
    assert.equal((await publish(workOrders)).status, 200); assert.equal((await publish(packet)).status, 200)
    assert.equal((await launch('invalid.signature.token')).status, 403)
    const staffOpened = await launch(token(restrictedStaff)); assert.equal(staffOpened.status, 200)
    const staffHome = (await staffOpened.json() as { eventResponse: string }).eventResponse
    assert.deepEqual([...document(staffHome).querySelectorAll('main button')].map(button => button.textContent), ['Work Orders'])
    const staffSession = findForm(staffHome, targetView('work-orders')).get('session')!
    const staffCommand = (values: Record<string, string>) => view(new URLSearchParams({ session: staffSession, ...values }))
    assert.equal((await staffCommand({ command: 'navigate', view: 'work-orders' })).status, 200)
    const forbiddenCommands: Record<string, string>[] = [
      { command: 'navigate', view: 'loss-review' }, { command: 'navigate', view: 'loss-detail', jobUuid },
      { command: 'version', view: 'loss-review' }, { command: 'save', previewToken: 'forged-preview' },
    ]
    for (const values of forbiddenCommands) assert.equal((await staffCommand(values)).status, 403)
    assert.equal((await launch(token(restrictedStaff, randomUUID(), 0, 'ops_loss_review', jobUuid))).status, 403)
    assert.equal((await launch(token(randomUUID()))).status, 403)
    assert.equal((await launch(token(linkedStaff, randomUUID(), 600))).status, 403)
    const signed = token(), opened = await launch(signed); assert.equal(opened.status, 200)
    assert.equal((await launch(signed)).status, 409)
    const home = (await opened.json() as { eventResponse: string }).eventResponse
    assert.equal(document(home).querySelector('h1')?.textContent, 'RGTools')
    assert.deepEqual([...document(home).querySelectorAll('main button')].map(button => button.textContent), ['Work Orders', 'Loss Review'])
    const mixedMenu = await launch(token(linkedStaff, randomUUID(), 0, 'OpS_DaShBoArD_MeNu'))
    assert.equal(mixedMenu.status, 200)
    const mixedJob = await launch(token(linkedStaff, randomUUID(), 0, 'OpS_LoSs_ReViEw', jobUuid))
    assert.equal(mixedJob.status, 200)
    assert.match((await mixedJob.json() as { eventResponse: string }).eventResponse, new RegExp(number))
    const workResponse = await view(findForm(home, targetView('work-orders'))); assert.equal(workResponse.status, 200)
    const workHtml = await workResponse.text()
    assert.equal(document(workHtml).querySelectorAll('table[aria-label="Every work order"] tbody tr').length, 5)
    const adminSession = findForm(home, targetView('work-orders')).get('session')!
    const command = (values: Record<string, string>) => view(new URLSearchParams({ session: adminSession, ...values }))
    const workVersion = await command({ command: 'version', view: 'work-orders' })
    assert.equal(workVersion.status, 200); assert.equal((await workVersion.json()).version, workOrders.publicationId)
    const refresh = await command({ command: 'refresh-work-orders' })
    assert.equal(refresh.status, 200)
    assert.equal((await refresh.json()).ok, false, 'No real webhook is configured or invoked by the HTTP fixture')
    const independentlyPaged = await command({ command: 'navigate', view: 'work-orders', pageSize: '5', itemsPageSize: '10' })
    assert.equal(independentlyPaged.status, 200)
    const independentDocument = document(await independentlyPaged.text())
    assert.equal(independentDocument.querySelectorAll('table[aria-label="Every work order"] tbody tr').length, 5)
    assert.equal(independentDocument.querySelectorAll('table[aria-label="Due work order products"] tbody tr').length, 6)
    const history = findForm(workHtml, form => form.querySelector(`input[name="publication"][value="${workOrders.publicationId}"]`) !== null)
    const historyResponse = await view(history); assert.equal(historyResponse.status, 200)
    assert.match(await historyResponse.text(), /Before|After/)
    const firstSourceRow = document(workHtml).querySelector('table[aria-label="Every work order"] tbody tr')
    assert.deepEqual([...firstSourceRow!.querySelectorAll('.source-text')].map(cell => cell.textContent), workOrders.tables.jobs[0].cells)
    const listResponse = await view(findForm(home, targetView('loss-review'))); assert.equal(listResponse.status, 200)
    const listSearch = findForm(await listResponse.text(), form => form.querySelector('input[name=q]') !== null)
    listSearch.set('q', number)
    listSearch.set('reviewState', 'Needs review'); listSearch.set('outcome', 'Unknown')
    const filtered = await view(listSearch); assert.equal(filtered.status, 200)
    const detailRequest = findForm(await filtered.text(), targetView('loss-detail'))
    assert.equal(detailRequest.get('jobUuid'), jobUuid)
    const detail = await view(detailRequest); assert.equal(detail.status, 200)
    const detailHtml = await detail.text()
    const returnToList = findForm(detailHtml, targetView('loss-review'))
    assert.equal(returnToList.get('q'), number)
    assert.equal(returnToList.get('reviewState'), 'Needs review'); assert.equal(returnToList.get('outcome'), 'Unknown')
    const returnedList = await view(returnToList); assert.equal(returnedList.status, 200)
    assert.equal(document(await returnedList.text()).querySelector<HTMLInputElement>('input[name=q]')?.value, number)
    const exact = document(detailHtml).querySelector('table[aria-label="Original Board 6 source row"] tbody tr')
    assert.deepEqual([...exact!.querySelectorAll('td')].map(cell => cell.textContent), packet.cases[0].board6)
    const confirm = findForm(detailHtml, form => form.querySelector('input[name=action][value=confirm]') !== null)
    confirm.set('evidenceId', 'fictional-feed-note'); confirm.set('acknowledgedEvidence', 'on')
    const staffPreview = new URLSearchParams(confirm); staffPreview.set('session', staffSession)
    assert.equal((await view(staffPreview)).status, 403)
    const preview = await view(confirm); assert.equal(preview.status, 200)
    assert.equal((await readLossReviewCase(jobUuid))?.decision, null)
    const save = findForm(await preview.text(), form => form.querySelector('input[name=command][value=save]') !== null)
    assert.ok(save.has('previewToken')); assert.equal(save.has('clientReason'), false)
    assert.equal(save.get('returnQ'), number); assert.equal(save.get('returnReviewState'), 'Needs review')
    const staffSave = new URLSearchParams(save); staffSave.set('session', staffSession)
    assert.equal((await view(staffSave)).status, 403)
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
    const lossVersion = await command({ command: 'version', view: 'loss-review' })
    assert.equal(lossVersion.status, 200); assert.equal((await lossVersion.json()).version, newer.publicationId)
    await db.update(users).set({ role: 'staff' }).where(eq(users.id, adminId))
    assert.equal((await view(findForm(home, targetView('work-orders')))).status, 200)
    assert.equal((await view(findForm(home, targetView('loss-review')))).status, 403)
    assert.equal((await view(save)).status, 403)
    await db.update(users).set({ servicem8StaffUuid: null }).where(eq(users.id, staffId))
    assert.equal((await staffCommand({ command: 'navigate', view: 'work-orders' })).status, 403)
    const result = { fictional: true, browserUsed: false, serviceM8Requests: 0, oneAddonTwoDashboards: true, verifiedStaffLaunch: true,
      roleAndReplayDenied: true, exactWorkOrdersAndBoard6Cells: true, previewBeforeSave: true, humanDecisionSavedOnce: true,
      updatedSourcePreservedDecision: true, noCredentialsLoginRequiredForEmbeddedStaff: true, mixedCaseMenuAndJobEvents: true,
      staffWorkOrdersAndLossIsolation: true, independentPageSizes: true, publicationHistory: true, acceptedVersionChecks: true,
      unconfiguredRefreshMadeNoExternalRequest: true, mappingRevocation: true, lossListContextRetained: true }
    writeFileSync(path.join(evidence, 'http-acceptance.json'), JSON.stringify(result, null, 2))
    console.log('RG413 HTTP acceptance PASS: RGTools signed staff launch -> permitted dashboards -> exact tables/history/filters -> preview/Confirm -> idempotent save; changed source retains decision, demotion retains Work Orders and denies losses, mapping revocation denies access.')
  } finally {
    if (app.exitCode === null) { app.kill(); await new Promise(resolve => app.once('exit', resolve)) }
    closeSync(log)
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
