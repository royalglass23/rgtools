// Real loopback HTTP and owned PostgreSQL only; no browser or ServiceM8 requests.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { modules, quotes, settings, users } from '@rgtools/db/schema'
import { DEFAULT_MENU_AVAILABILITY, MENU_AVAILABILITY_SETTING_KEY } from '@/lib/menu-availability'
import { board6Fixture } from '@/modules/kanban/__tests__/board6-fixture'
import { publicationFixture } from '@/modules/kanban/__tests__/publication-fixture'
import { readLossReviewCase } from '@/modules/loss-review/repository'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const web = path.join(root, 'apps/web'), evidence = path.join(root, 'tmp/ops-dashboard')
const base = 'http://127.0.0.1:3060', publicOrigin = 'https://rgtools-git-dev-royalglass-debugs-projects.vercel.app'
const expectedUrl = 'postgresql://rg410@127.0.0.1:55450/rg410_loss_review?sslmode=disable'
const { JSDOM } = createRequire(import.meta.url)('jsdom')
const document = (html: string): Document => new JSDOM(html).window.document
const exec = promisify(execFile)
const pythonBoard = `
import json, os, sys, tempfile
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from board6_staff_review import publish_reviewed_board
class OwnedLoopback:
    def open(self, request, timeout):
        return urlopen(Request('http://127.0.0.1:3060' + urlsplit(request.full_url).path,
                               data=request.data, headers=dict(request.header_items())), timeout=timeout)
with tempfile.TemporaryDirectory() as work:
    report = Path(work) / 'reviewed.json'
    report.write_text('{"lastGood":true}', encoding='utf-8')
    try:
        receipt = publish_reviewed_board(json.loads(sys.argv[1]), out=report, source_path=Path(work) / 'source.json',
                        url='https://www.rgtools.co.nz/api/kanban/publish', opener=OwnedLoopback(),
                        read_secret=os.environ['KANBAN_LOSS_REVIEW_READ_SECRET'], publish_secret=os.environ['KANBAN_PUBLISH_SECRET'])
    except ValueError as error:
        print(json.dumps({'error': str(error), 'report': json.loads(report.read_text(encoding='utf-8'))}))
    else:
        print(json.dumps({'receipt': receipt, 'report': json.loads(report.read_text(encoding='utf-8'))}))
`

async function main() {
  if (process.env.DATABASE_URL !== expectedUrl || process.env.RG410_TEST_DATABASE_URL !== expectedUrl) throw new Error('Exact owned fixture required')
  const sentinel = process.env.RG410_TEST_DATABASE_SENTINEL, publishSecret = process.env.KANBAN_PUBLISH_SECRET
  if (!sentinel || !/^[a-f0-9]{64}$/.test(sentinel) || !publishSecret) throw new Error('Fixture identity missing')
  const adminId = randomUUID(), staffId = randomUUID(), linkedStaff = randomUUID(), restrictedStaff = randomUUID(), accountUuid = randomUUID()
  const quoteId = randomUUID()
  const appSecret = randomBytes(32).toString('hex'), readSecret = randomBytes(32).toString('hex'), marker = randomUUID().slice(0, 8)
  await db.transaction(async tx => {
    const proof = await tx.execute(sql`SELECT current_database() AS database, current_user AS role, host(inet_server_addr()) AS host, inet_server_port() AS port, sentinel FROM rgtools_e2e.database_sentinel WHERE id=1`)
    const row = proof.rows[0]
    if (row?.database !== 'rg410_loss_review' || row.role !== 'rg410' || row.host !== '127.0.0.1' || row.port !== 55450 || row.sentinel !== sentinel) throw new Error('Refusing fixture mutation')
    await tx.insert(users).values([
      { id: adminId, username: `ops-fictional-admin-${marker}`, passwordHash: 'not-a-login-password', role: 'admin', servicem8StaffUuid: linkedStaff },
      { id: staffId, username: `ops-fictional-staff-${marker}`, passwordHash: 'not-a-login-password', role: 'staff', servicem8StaffUuid: restrictedStaff },
    ])
    await tx.insert(modules).values({ name: 'Fictional Quote Tracker', slug: 'quote-tracker', isActive: true, adminOnly: false })
      .onConflictDoUpdate({ target: modules.slug, set: { isActive: true, adminOnly: false } })
    await tx.insert(settings).values({ key: MENU_AVAILABILITY_SETTING_KEY, value: JSON.stringify(DEFAULT_MENU_AVAILABILITY) })
      .onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(DEFAULT_MENU_AVAILABILITY) } })
    await tx.insert(quotes).values({ id: quoteId, servicem8Uuid: randomUUID(), clientName: `Fictional Quote ${marker}`, quoteValue: '2500.00', workOrderId: `QUOTE-${marker}`, statusTag: 'hot', createdAt: new Date(Date.now() - 4 * 86400000), expiresAt: new Date(Date.now() + 7 * 86400000), jobAddress: 'Example Road' })
  })
  const packet = { ...board6Fixture(), publicationId: randomUUID(), sourceAsOf: new Date(Date.now() - 3000).toISOString(), generatedAt: new Date(Date.now() - 2000).toISOString() }
  const jobUuid = randomUUID(), number = `OPS-FICTIONAL-${marker}`
  packet.cases[0].jobUuid = jobUuid; packet.cases[0].jobNumber = number; packet.cases[0].board6[0] = number
  const workOrders = { ...publicationFixture(), publicationId: randomUUID(), sourceAsOf: packet.sourceAsOf, generatedAt: packet.generatedAt }
  workOrders.tables.jobs = Array.from({ length: 6 }, (_, index) => ({ id: `fictional-work-${marker}-${index}`, cells: [...workOrders.tables.jobs[0].cells] }))
  workOrders.tables.products = Array.from({ length: 6 }, (_, index) => ({ id: `fictional-product-${marker}-${index}`, cells: [...workOrders.tables.products[0].cells] }))
  for (let index = 1; index < 6; index++) {
    workOrders.tables.jobs[index].cells[0] = `HTTP-FICTIONAL-${index}`
    workOrders.tables.products[index].cells[0] = `HTTP-FICTIONAL-${index}\nFictional Customer\nExample Road`
  }
  mkdirSync(evidence, { recursive: true })
  const log = openSync(path.join(evidence, 'http-app.log'), 'w')
  const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3060'], {
    cwd: web, windowsHide: true, stdio: ['ignore', log, log],
    env: { ...process.env, NODE_ENV: 'production', OPS_DASHBOARD_ENABLED: 'true', OPS_DASHBOARD_APP_SECRET: appSecret, OPS_DASHBOARD_ACCOUNT_UUID: accountUuid, OPS_DASHBOARD_BASE_URL: publicOrigin, OPS_DASHBOARD_APP_ID: 'fictional-ops-app', KANBAN_BOT_WEBHOOK_URL: '', KANBAN_LOSS_REVIEW_READ_SECRET: readSecret, SERVICEM8_API_KEY: '' },
  })
  const request = (route: string, options: RequestInit = {}) => fetch(base + route, { ...options, redirect: 'manual' })
  function token(staff = linkedStaff, jti = randomUUID(), age = 0, eventName = 'ops_dashboard_menu', job?: string) {
    const claims = { eventVersion: '1.0', eventName, eventArgs: job ? { jobUUID: job } : [], auth: { accountUUID: accountUuid, staffUUID: staff }, iat: Math.floor(Date.now() / 1000) - age, jti }
    const body = [{ alg: 'HS256', typ: 'JWT' }, claims].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')
    return body + '.' + createHmac('sha256', appSecret).update(body).digest('base64url')
  }
  const launch = (jwt = token()) => request('/api/ops-dashboard/events', { method: 'POST', headers: { 'Content-Type': 'application/jwt' }, body: jwt })
  const publish = (value: unknown) => request('/api/kanban/publish', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${publishSecret}` }, body: JSON.stringify(value) })
  const kanbanBuild = async (envelope: typeof packet, credential = readSecret) => JSON.parse((await exec('python', ['-c', pythonBoard, JSON.stringify(envelope)], {
    cwd: path.join(root, 'scripts/kanban'), env: { ...process.env, KANBAN_LOSS_REVIEW_READ_SECRET: credential }, timeout: 20000,
  })).stdout)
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
    assert.equal(declared.name, 'RGTools'); assert.equal(declared.menuItems.length, 1); assert.equal(declared.actions.length, 0)
    assert.equal((await request('/favicon-royalglass.png')).status, 200)
    assert.equal((await publish(workOrders)).status, 200); assert.equal((await publish(packet)).status, 200)
    assert.equal((await launch('invalid.signature.token')).status, 403)
    const staffOpened = await launch(token(restrictedStaff)); assert.equal(staffOpened.status, 200)
    const staffHome = (await staffOpened.json() as { eventResponse: string }).eventResponse
    assert.deepEqual([...document(staffHome).querySelectorAll('main button')].map(button => button.textContent), ['Work Orders', 'Loss Review', 'Quote Tracker'])
    const staffSession = findForm(staffHome, targetView('work-orders')).get('session')!
    const staffCommand = (values: Record<string, string>) => view(new URLSearchParams({ session: staffSession, ...values }))
    assert.equal((await staffCommand({ command: 'navigate', view: 'work-orders' })).status, 200)
    const staffLossCommands: Record<string, string>[] = [
      { command: 'navigate', view: 'loss-review' }, { command: 'navigate', view: 'loss-detail', jobUuid },
      { command: 'version', view: 'loss-review' },
    ]
    for (const values of staffLossCommands) assert.equal((await staffCommand(values)).status, 200)
    assert.equal((await staffCommand({ command: 'save', previewToken: 'forged-preview' })).status, 403)
    assert.equal((await launch(token(restrictedStaff, randomUUID(), 0, 'ops_loss_review', jobUuid))).status, 200)
    assert.equal((await launch(token(randomUUID()))).status, 403)
    assert.equal((await launch(token(linkedStaff, randomUUID(), 600))).status, 403)
    const signed = token(), opened = await launch(signed); assert.equal(opened.status, 200)
    assert.equal((await launch(signed)).status, 409)
    const home = (await opened.json() as { eventResponse: string }).eventResponse
    assert.equal(document(home).querySelector('h1'), null)
    assert.equal(document(home).querySelector('header'), null)
    assert.deepEqual([...document(home).querySelectorAll('main button')].map(button => button.textContent), ['Work Orders', 'Loss Review', 'Quote Tracker'])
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
    const quoteOverview = await command({ command: 'navigate', view: 'quote-tracker', trackedIn: '14' })
    assert.equal(quoteOverview.status, 200)
    const quoteOverviewHtml = await quoteOverview.text()
    assert.equal(document(quoteOverviewHtml).querySelector('h1')?.textContent, 'Quote Tracker')
    assert.match(quoteOverviewHtml, /Total value/)
    const quoteListRequest = findForm(quoteOverviewHtml, targetView('quote-list'))
    assert.equal(quoteListRequest.get('trackedIn'), '14')
    const quoteList = await view(quoteListRequest); assert.equal(quoteList.status, 200)
    const quoteDetailRequest = findForm(await quoteList.text(), form => form.querySelector(`input[name=quoteId][value="${quoteId}"]`) !== null)
    const quoteDetail = await view(quoteDetailRequest); assert.equal(quoteDetail.status, 200)
    const quoteDetailHtml = await quoteDetail.text()
    assert.match(quoteDetailHtml, new RegExp(`Fictional Quote ${marker}`))
    assert.equal(document(quoteDetailHtml).querySelector('a[href*="/q/"]'), null)
    assert.equal((await view(findForm(quoteDetailHtml, targetView('quote-list')))).status, 200)
    assert.equal((await staffCommand({ command: 'navigate', view: 'quote-tracker' })).status, 200)
    await db.update(modules).set({ isActive: false }).where(eq(modules.slug, 'quote-tracker'))
    for (const nativeCommand of [command, staffCommand]) {
      for (const quoteView of ['quote-tracker', 'quote-list', 'quote-detail']) assert.equal((await nativeCommand({ command: 'navigate', view: quoteView, ...(quoteView === 'quote-detail' ? { quoteId } : {}) })).status, 403)
    }
    const hiddenQuotes = await command({ command: 'navigate', view: 'home' })
    assert.doesNotMatch(await hiddenQuotes.text(), /input[^>]*name="view"[^>]*value="quote-tracker"/)
    await db.update(modules).set({ isActive: true }).where(eq(modules.slug, 'quote-tracker'))
    const staffQuotesDisabled = structuredClone(DEFAULT_MENU_AVAILABILITY)
    staffQuotesDisabled.staff['quote-tracker'] = false
    await db.update(settings).set({ value: JSON.stringify(staffQuotesDisabled) }).where(eq(settings.key, MENU_AVAILABILITY_SETTING_KEY))
    assert.equal((await staffCommand({ command: 'navigate', view: 'quote-tracker' })).status, 403)
    assert.equal((await command({ command: 'navigate', view: 'quote-tracker' })).status, 200)
    await db.update(settings).set({ value: JSON.stringify(DEFAULT_MENU_AVAILABILITY) }).where(eq(settings.key, MENU_AVAILABILITY_SETTING_KEY))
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
    const closeEditor = (form: HTMLFormElement) => targetView('loss-review')(form) && form.closest('[data-inline-loss-editor]') !== null
    const returnToList = findForm(detailHtml, closeEditor)
    assert.equal(returnToList.get('q'), number)
    assert.equal(returnToList.get('reviewState'), 'Needs review'); assert.equal(returnToList.get('outcome'), 'Unknown')
    const returnedList = await view(returnToList); assert.equal(returnedList.status, 200)
    const returned = document(await returnedList.text())
    assert.equal(returned.querySelector<HTMLInputElement>('input[name=q]')?.value, number)
    assert.equal(returned.querySelector('[data-inline-loss-editor]'), null)
    const inline = document(detailHtml).querySelector('table[aria-label="Board 6 loss review queue"] [data-inline-loss-editor]')
    assert.ok(inline)
    const exact = document(detailHtml).querySelector('table[aria-label="Board 6 loss review queue"] tbody tr')
    assert.deepEqual([...exact!.querySelectorAll('td > .source-text')].map(cell => cell.textContent), packet.cases[0].board6)
    const wrongCredential = await request('/api/kanban/loss-review-decisions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${publishSecret}` }, body: JSON.stringify({ schemaVersion: 1, jobUuids: [jobUuid] }) })
    assert.equal(wrongCredential.status, 401)
    assert.equal((await kanbanBuild(packet)).report.rows[0].staffDecision, null)
    const save = findForm(detailHtml, form => form.querySelector('input[name=action][value=correct]') !== null)
    assert.equal(save.get('command'), 'save-review'); assert.equal(save.has('previewToken'), false)
    assert.equal(inline.querySelector('input[name=action][value=keep_unknown]'), null)
    save.set('outcome', 'Lost'); save.set('clientReason', 'Price / budget'); save.set('internalReason', '')
    save.set('explanation', 'Customer chose the cheaper quote.'); save.set('sourceAndDate', 'Fictional client note, 30 November')
    save.set('evidenceBasis', 'Client-confirmed'); save.set('nextCheck', '2026-12-15')
    save.set('evidenceId', 'fictional-feed-note'); save.set('acknowledgedEvidence', 'on')
    assert.equal(save.get('returnQ'), number); assert.equal(save.get('returnReviewState'), 'Needs review')
    assert.equal((await readLossReviewCase(jobUuid))?.decision, null)
    const saved = await view(save); assert.equal(saved.status, 200)
    const savedHtml = await saved.text()
    assert.match(document(savedHtml).querySelector('[data-inline-loss-editor]')!.textContent!, /Decision saved\. Revision 1\./)
    const retried = await view(save); assert.equal(retried.status, 200)
    const reviewed = await readLossReviewCase(jobUuid)
    assert.equal(reviewed?.history.length, 1); assert.equal(reviewed.decision?.actorId, adminId)
    assert.equal(reviewed.decision?.reviewerName, `RGTools user: ops-fictional-admin-${marker}`)
    const originalDecision = JSON.stringify(reviewed.decision)
    const newer = structuredClone(packet); newer.publicationId = randomUUID()
    newer.sourceAsOf = new Date(Date.now() + 100).toISOString(); newer.generatedAt = new Date(Date.now() + 200).toISOString()
    newer.cases[0].board6[3] = '$5,000'
    const { report: nextReport, receipt } = await kanbanBuild(newer)
    assert.equal(receipt.publicationId, newer.publicationId)
    assert.deepEqual(nextReport.applied, [{ jobUuid, revision: 1 }])
    assert.equal(nextReport.rows[0].cells[8], 'Staff review: Lost · Price / budget')
    assert.equal(nextReport.rows[0].cells[9], 'Staff next check: 2026-12-15')
    assert.equal(newer.cases[0].board6[8], 'Recorded note — authority unverified')
    const refreshed = await readLossReviewCase(jobUuid)
    assert.equal(JSON.stringify(refreshed?.decision), originalDecision); assert.equal(refreshed?.history.length, 1)
    assert.equal(refreshed?.board6?.cells[3], '$5,000'); assert.equal(refreshed?.needsRereview, false)
    const stale = new URLSearchParams(save)
    stale.set('requestId', randomUUID())
    stale.set('explanation', 'Retain this unsaved text.')
    const staleResponse = await view(stale)
    assert.equal(staleResponse.status, 409)
    assert.equal(document(await staleResponse.text()).querySelector<HTMLTextAreaElement>('[data-inline-loss-editor] textarea[name=explanation]')?.value, 'Retain this unsaved text.')
    const changed = structuredClone(newer); changed.publicationId = randomUUID()
    changed.sourceAsOf = new Date(Date.parse(newer.sourceAsOf) + 1).toISOString()
    changed.generatedAt = new Date(Date.parse(newer.generatedAt) + 1).toISOString()
    changed.cases[0].evidence[0].text = 'We selected another supplier.'
    const { report: rereviewReport } = await kanbanBuild(changed)
    assert.deepEqual(rereviewReport.applied, [])
    assert.match(rereviewReport.rows[0].cells[8], /Staff review needs re-review \(revision 1\)/)
    assert.equal(rereviewReport.rows[0].staffDecision.clientReason, 'Price / budget')
    assert.equal(JSON.stringify((await readLossReviewCase(jobUuid))?.decision), originalDecision)
    assert.equal((await readLossReviewCase(jobUuid))?.needsRereview, true)
    assert.equal((await kanbanBuild(changed)).receipt.duplicate, true)
    assert.equal((await publish({ ...newer, publicationId: randomUUID() })).status, 409)
    const deniedBuild = await kanbanBuild(changed, randomBytes(32).toString('hex'))
    assert.match(deniedBuild.error, /Last reviewed report retained/)
    assert.deepEqual(deniedBuild.report, { lastGood: true })
    const lossVersion = await command({ command: 'version', view: 'loss-review' })
    assert.equal(lossVersion.status, 200); assert.equal((await lossVersion.json()).version, changed.publicationId)
    const staffDetail = new URLSearchParams(detailRequest); staffDetail.set('session', staffSession)
    const freshReview = await view(staffDetail)
    assert.equal(freshReview.status, 200)
    const unknown = findForm(await freshReview.text(), form => form.querySelector('input[name=action][value=correct]') !== null)
    unknown.set('outcome', 'Unknown'); unknown.set('explanation', 'The new evidence does not establish a reason.')
    for (const field of ['clientReason', 'internalReason', 'sourceAndDate', 'evidenceBasis', 'evidenceId', 'acknowledgedEvidence']) unknown.delete(field)
    const unknownResult = await view(unknown)
    assert.equal(unknownResult.status, 200); assert.match(await unknownResult.text(), /Decision saved\. Revision 2\./)
    const unknownCase = await readLossReviewCase(jobUuid)
    assert.equal(unknownCase?.decision?.values.outcome, 'Unknown')
    assert.equal(unknownCase?.decision?.actorId, staffId)
    assert.equal(unknownCase?.decision?.reviewerName, `RGTools user: ops-fictional-staff-${marker}`)
    assert.equal(unknownCase?.history.length, 2)
    assert.equal(JSON.stringify(unknownCase?.history[0]), originalDecision)
    await db.update(users).set({ role: 'staff' }).where(eq(users.id, adminId))
    assert.equal((await view(findForm(home, targetView('work-orders')))).status, 200)
    assert.equal((await view(findForm(home, targetView('loss-review')))).status, 200)
    await db.update(users).set({ servicem8StaffUuid: null }).where(eq(users.id, staffId))
    assert.equal((await staffCommand({ command: 'navigate', view: 'work-orders' })).status, 403)
    for (const values of staffLossCommands) assert.equal((await staffCommand(values)).status, 403)
    assert.equal((await view(unknown)).status, 403)
    const result = { fictional: true, browserUsed: false, serviceM8Requests: 0, oneAddonThreeDashboards: true, verifiedStaffLaunch: true,
      readOnlyQuoteOverviewListDetail: true, currentQuoteModuleAndRoleMenuRevocation: true, redundantHomeLabelsRemoved: true, jobReviewShortcutRemoved: true,
      unlinkedAndReplayDenied: true, exactWorkOrdersAndBoard6Cells: true, directSave: true, unknownSavedFromOutcome: true, humanDecisionSavedOnce: true,
      updatedSourcePreservedDecision: true, inlineDecisionSaved: true, nextKanbanBuildAppliedExactRevision: true,
      nextPublicationPreservedDecisionAndFlaggedReReview: true, noCredentialsLoginRequiredForEmbeddedStaff: true, mixedCaseMenuAndJobEvents: true,
      staffWorkOrdersAndLossAccess: true, independentPageSizes: true, publicationHistory: true, acceptedVersionChecks: true,
      unconfiguredRefreshMadeNoExternalRequest: true, mappingRevocation: true, lossListContextRetained: true }
    writeFileSync(path.join(evidence, 'http-acceptance.json'), JSON.stringify(result, null, 2))
    console.log('RGTools HTTP acceptance PASS: direct Loss Review save, Unknown outcome, exact Board 6 revision preservation, retry and staff access checks.')
  } finally {
    if (app.exitCode === null) { app.kill(); await new Promise(resolve => app.once('exit', resolve)) }
    closeSync(log)
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
