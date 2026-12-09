// Real loopback HTTP and owned PostgreSQL only; no browser or ServiceM8 requests.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { auditLog, modules, quotes, settings, users } from '@rgtools/db/schema'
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
const mockServiceM8Origin = 'https://servicem8.rg420.invalid'
const viewerOrigin = 'https://quotes.rg420.invalid'
const producedQuote = {
  items: [
    { name: 'Tempered panel', active: 1, quantity: '2', price: '80.00' },
    { name: 'Mounting clips', active: 1, quantity: '3', price: '20.00' },
  ],
  lines: [
    'FICTIONAL SERVICE M8 QUOTE',
    'Tempered panel | Qty 2 | Unit 80.00 | Line 160.00',
    'Mounting clips | Qty 3 | Unit 20.00 | Line 60.00',
    'Subtotal NZD 220.00',
    'GST NZD 33.00',
    'Total NZD 253.00',
  ],
}
function fixtureQuotePdf(lines: readonly string[] = []) {
  const contents = lines.length ? ['BT /F1 11 Tf 40 740 Td 16 TL',
    ...lines.map((line, index) => `${index ? 'T* ' : ''}(${line.replace(/[\\()]/g, '\\$&')}) Tj`), 'ET\n'].join('\n') : ''
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(contents)} >>\nstream\n${contents}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  return pdf + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    + offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`
}
const fixturePdf = fixtureQuotePdf()
const generatedFixturePdf = fixtureQuotePdf(producedQuote.lines)
async function assertViewerPdf(link: string, code: string, storageDir: string, expected = fixturePdf) {
  // Run the actual Worker locally, with its database request bridged to the owned fixture.
  const viewerRequire = createRequire(path.join(root, 'workers/viewer/package.json'))
  const { neonConfig } = viewerRequire('@neondatabase/serverless') as { neonConfig: { fetchFunction?: typeof fetch } }
  const { default: viewer } = viewerRequire('./src/index.ts') as {
    default: { fetch(request: Request, env: { DATABASE_URL: string; QUOTES_BUCKET: { get(key: string): Promise<{ body: Buffer }> } }): Promise<Response> }
  }
  const beforeFetch = neonConfig.fetchFunction
  neonConfig.fetchFunction = async (_input, init) => {
    const query = JSON.parse(String(init?.body)) as { query: string; params: unknown[] }
    assert.deepEqual(query.params, [code])
    assert.match(query.query, /^\s*SELECT\s[\s\S]+\sFROM quotes\s+WHERE short_code = \$1\s+LIMIT 1\s*$/i)
    const [prefix, suffix] = query.query.split('$1')
    assert.ok(prefix && suffix && !query.query.includes(';'))
    const result = await db.execute(sql`${sql.raw(prefix)}${code}${sql.raw(suffix)}`)
    return Response.json({
      fields: result.fields.map(field => ({ name: field.name, dataTypeID: field.dataTypeID })),
      rows: result.rows.map(row => result.fields.map(field => row[field.name])),
    })
  }
  try {
    const response = await viewer.fetch(new Request(`${link}/pdf`), {
      DATABASE_URL: 'postgresql://fixture:fixture@rg420-viewer.invalid/fixture',
      QUOTES_BUCKET: { async get(key) {
        assert.match(key, /^quotes\/[A-Za-z0-9]+\/[0-9a-f-]+\.pdf$/)
        return { body: readFileSync(path.join(storageDir, key)) }
      } },
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'application/pdf')
    const servedPdf = Buffer.from(await response.arrayBuffer())
    assert.deepEqual(servedPdf, Buffer.from(expected))
    return servedPdf
  } finally {
    neonConfig.fetchFunction = beforeFetch
  }
}
function quoteSourcePreload(job: string, missingPdfJob: string, generatedQuoteJob: string, attachment: string, jobNumber: string) {
  // Only the built fixture process uses this source. Any unhandled ServiceM8 request fails locally.
  const source = `import assert from 'node:assert/strict';
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== ${JSON.stringify(mockServiceM8Origin)} && url.hostname !== 'api.servicem8.com') return originalFetch(input, init);
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const job = ${JSON.stringify(job)}, missingPdfJob = ${JSON.stringify(missingPdfJob)}, generatedQuoteJob = ${JSON.stringify(generatedQuoteJob)}, attachment = ${JSON.stringify(attachment)};
  if (method === 'POST' && url.pathname === '/platform_produce_document') {
    console.log('RG420 fixture: default quote document requested');
    assert.equal(url.href, ${JSON.stringify(mockServiceM8Origin + '/platform_produce_document')});
    assert.equal(init.redirect, 'error');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('accept'), 'application/octet-stream');
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('x-api-key'), 'fictional-rg420-full-access');
    assert.deepEqual(JSON.parse(init.body), {
      objectType: 'Job', objectUUID: generatedQuoteJob, templateType: 'Quote', outputFormat: 'pdf', storeToDiary: false,
    });
    return new Response(${JSON.stringify(generatedFixturePdf)}, { headers: { 'Content-Type': 'application/octet-stream' } });
  }
  if (method !== 'GET') throw new Error('ServiceM8 writes are forbidden in the fixture');
  const filter = url.searchParams.get('$filter') ?? '';
  const wanted = /^\\/api_1\\.0\\/job\\/([0-9a-f-]+)\\.json$/.exec(url.pathname)?.[1];
  if ([job, missingPdfJob, generatedQuoteJob].includes(wanted)) {
    const generated = wanted === generatedQuoteJob;
    return Response.json({ uuid: wanted, status: 'Quote', generated_job_id: ${JSON.stringify(jobNumber)} + (generated ? '-G' : ''), total_invoice_amount: generated ? '0.00' : '250.00' });
  }
  if (url.pathname === '/api_1.0/jobmaterial.json' && filter.includes(generatedQuoteJob)) return Response.json(${JSON.stringify(producedQuote.items)});
  if (url.pathname === '/api_1.0/jobmaterial.json' && (filter.includes(job) || filter.includes(missingPdfJob))) return Response.json([]);
  if (url.pathname === '/api_1.0/attachment.json' && (filter.includes(missingPdfJob) || filter.includes(generatedQuoteJob))) return Response.json([]);
  if (url.pathname === '/api_1.0/attachment.json' && filter.includes(job)) {
    return Response.json([{ uuid: attachment, attachment_source: 'QUOTE', active: 1, file_type: 'application/pdf', edit_date: '2026-12-01' }]);
  }
  if (url.pathname === '/api_1.0/Attachment/' + attachment + '.file') {
    return new Response(${JSON.stringify(fixturePdf)}, { headers: { 'Content-Type': 'application/pdf' } });
  }
  return new Response(null, { status: 404 });
};`
  return `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
}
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
  const nativeQuoteJob = randomUUID(), missingPdfJob = randomUUID(), generatedQuoteJob = randomUUID(), attachment = randomUUID(), nativeQuoteNumber = `RG420-${marker}`
  const storageDir = path.join(evidence, `fictional-quotes-${marker}`)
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
  const appLog = path.join(evidence, 'http-app.log')
  const log = openSync(appLog, 'w')
  const app = spawn(process.execPath, ['--import', quoteSourcePreload(nativeQuoteJob, missingPdfJob, generatedQuoteJob, attachment, nativeQuoteNumber),
    'node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3060'], {
    cwd: web, windowsHide: true, stdio: ['ignore', log, log],
    env: { ...process.env, NODE_ENV: 'production', OPS_DASHBOARD_ENABLED: 'true', OPS_DASHBOARD_QUOTE_LINK_ENABLED: 'true',
      OPS_DASHBOARD_QUOTE_GENERATION_JOB_UUID: generatedQuoteJob,
      OPS_DASHBOARD_APP_SECRET: appSecret, OPS_DASHBOARD_ACCOUNT_UUID: accountUuid, OPS_DASHBOARD_BASE_URL: publicOrigin,
      OPS_DASHBOARD_APP_ID: 'fictional-ops-app', KANBAN_BOT_WEBHOOK_URL: '', KANBAN_LOSS_REVIEW_READ_SECRET: readSecret,
      STORAGE_DRIVER: 'local', LOCAL_STORAGE_DIR: storageDir, VIEWER_BASE_URL: viewerOrigin,
      SERVICEM8_API_BASE_URL: `${mockServiceM8Origin}/api_1.0`, SERVICEM8_API_KEY: 'fictional-rg420-read-only', SERVICEM8_API_KEY_FULL: 'fictional-rg420-full-access' },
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
  const targetCommand = (value: string) => (form: HTMLFormElement) => form.querySelector(`input[name="command"][value="${value}"]`) !== null
  try {
    const readyBy = Date.now() + 45000
    while (true) {
      try { if ((await request('/api/auth/csrf')).status < 500) break } catch { /* owned server is starting */ }
      if (app.exitCode !== null || Date.now() > readyBy) throw new Error('Owned Next fixture failed to start; inspect tmp/ops-dashboard/http-app.log')
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    const manifest = await request('/api/ops-dashboard/manifest'); assert.equal(manifest.status, 200)
    const declared = await manifest.json() as { name: string; menuItems: unknown[]; actions: unknown[] }
    assert.equal(declared.name, 'RGTools'); assert.equal(declared.menuItems.length, 1)
    assert.deepEqual(declared.actions, [{ name: 'Get RGTools quote link', type: 'online', entity: 'job', iconURL: `${publicOrigin}/servicem8-quote-link.png`, event: 'ops_get_quote_link', location: 'modal' }])
    assert.equal((await request('/favicon-royalglass.png')).status, 200)
    assert.equal((await request('/servicem8-quote-link.png')).status, 200)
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
    async function openQuote(job: string, actorId = linkedStaff) {
      const response = await launch(token(actorId, randomUUID(), 0, 'ops_get_quote_link', job))
      assert.equal(response.status, 200)
      return (await response.json() as { eventResponse: string }).eventResponse
    }
    const quoteRows = (job: string) => db.select().from(quotes).where(eq(quotes.servicem8Uuid, job))
    const generationCount = () => readFileSync(appLog, 'utf8').match(/RG420 fixture: default quote document requested/g)?.length ?? 0
    const initialQuote = await openQuote(nativeQuoteJob)
    assert.match(initialQuote, /Create tracked link/)
    assert.doesNotMatch(initialQuote, /Generate quote and create link/)
    assert.equal((await quoteRows(nativeQuoteJob)).length, 0)
    const bootstrapQuote = await view(findForm(initialQuote, targetCommand('show-quote-link')))
    assert.equal(bootstrapQuote.status, 200)
    assert.equal((await quoteRows(nativeQuoteJob)).length, 0)
    const quoteSubmit = findForm(await bootstrapQuote.text(), targetCommand('create-quote-link'))
    const swapped = new URLSearchParams(quoteSubmit); swapped.set('jobUuid', missingPdfJob)
    assert.equal((await view(swapped)).status, 403)
    const missing = await view(findForm(await openQuote(missingPdfJob), targetCommand('create-quote-link')))
    assert.equal(missing.status, 400); assert.match(await missing.text(), /Generate the quote in ServiceM8 first/)
    assert.equal((await quoteRows(missingPdfJob)).length, 0)
    const quoteResults = await Promise.all([view(quoteSubmit), view(quoteSubmit)])
    assert.ok(quoteResults.every(response => response.status === 200))
    const links = await Promise.all(quoteResults.map(async response => document(await response.text()).querySelector<HTMLInputElement>('#tracked-link')?.value))
    const [trackedQuote] = await quoteRows(nativeQuoteJob)
    assert.ok(trackedQuote?.pdfStorageKey && trackedQuote.shortCode)
    const publishedLink = `${viewerOrigin}/q/${trackedQuote.shortCode}`
    assert.deepEqual(links, [publishedLink, publishedLink])
    assert.equal(readFileSync(path.join(storageDir, trackedQuote.pdfStorageKey), 'utf8'), fixturePdf)
    await assertViewerPdf(publishedLink, trackedQuote.shortCode, storageDir)
    assert.equal(trackedQuote.ownerUserId, adminId)
    assert.equal(trackedQuote.workOrderId, nativeQuoteNumber)
    const quoteAudits = () => db.select().from(auditLog).where(sql`${auditLog.targetId} = ${trackedQuote.id} and ${auditLog.action} = 'quote.tracked_created'`)
    assert.deepEqual((await quoteAudits()).map(entry => entry.actorId), [adminId])
    const found = await command({ command: 'navigate', view: 'quote-list', q: trackedQuote.shortCode, trackedIn: 'all' })
    assert.equal(found.status, 200)
    const listedQuote = document(await found.text()).querySelector(`input[name="quoteId"][value="${trackedQuote.id}"]`)?.closest('tr')
    assert.match(listedQuote?.textContent ?? '', /250\.00/)
    const reopened = await openQuote(nativeQuoteJob)
    assert.equal(document(reopened).querySelector<HTMLInputElement>('#tracked-link')?.value, publishedLink)
    assert.ok(document(reopened).querySelector('button[data-copy-quote-link]'))
    assert.equal(generationCount(), 0, 'Diary reuse and empty billing do not call document generation')
    const generateScreen = await openQuote(generatedQuoteJob)
    assert.match(generateScreen, /Generate quote and create link/)
    assert.equal((await quoteRows(generatedQuoteJob)).length, 0)
    assert.equal(generationCount(), 0, 'Opening the action does not call document generation')
    const generateSubmit = findForm(generateScreen, targetCommand('create-quote-link'))
    const generatedResults = await Promise.all([view(generateSubmit), view(generateSubmit)])
    assert.ok(generatedResults.every(response => response.status === 200))
    const generatedLinks = await Promise.all(generatedResults.map(async response => document(await response.text()).querySelector<HTMLInputElement>('#tracked-link')?.value))
    const generatedRows = await quoteRows(generatedQuoteJob)
    assert.equal(generatedRows.length, 1)
    const [generatedQuote] = generatedRows
    assert.ok(generatedQuote.pdfStorageKey && generatedQuote.shortCode)
    assert.equal(generatedQuote.quoteValue, '253.00')
    assert.equal(generatedQuote.workOrderId, `${nativeQuoteNumber}-G`)
    assert.equal(generatedQuote.ownerUserId, adminId)
    const generatedLink = `${viewerOrigin}/q/${generatedQuote.shortCode}`
    assert.deepEqual(generatedLinks, [generatedLink, generatedLink])
    const servedPdf = await assertViewerPdf(generatedLink, generatedQuote.shortCode, storageDir, generatedFixturePdf)
    writeFileSync(path.join(evidence, 'rg420-generated-quote.pdf'), servedPdf)
    const reopenedGenerated = document(await openQuote(generatedQuoteJob))
    assert.equal(reopenedGenerated.querySelector<HTMLInputElement>('#tracked-link')?.value, generatedLink)
    assert.equal(generationCount(), 1, 'Concurrent explicit submissions and reopening reuse the generated quote link')
    await db.update(quotes).set({ expiresAt: new Date(Date.now() - 60 * 1000), archivedAt: new Date(), emailGateEnabled: true }).where(eq(quotes.id, trackedQuote.id))
    const reactivation = await openQuote(nativeQuoteJob)
    assert.match(reactivation, /previously shared copies/)
    const staleQuoteSubmit = await view(quoteSubmit); assert.equal(staleQuoteSubmit.status, 409)
    assert.equal((await quoteAudits()).length, 1)
    const reactivated = await view(findForm(reactivation, targetCommand('reactivate-quote-link')))
    assert.equal(reactivated.status, 200)
    assert.equal(document(await reactivated.text()).querySelector<HTMLInputElement>('#tracked-link')?.value, publishedLink)
    const [afterReactivation] = await quoteRows(nativeQuoteJob)
    assert.ok(afterReactivation?.pdfStorageKey)
    assert.equal(readFileSync(path.join(storageDir, afterReactivation.pdfStorageKey), 'utf8'), fixturePdf)
    assert.equal(afterReactivation.emailGateEnabled, true)
    assert.equal(afterReactivation.archivedAt, null)
    assert.equal((await quoteAudits()).length, 2)
    assert.equal(generationCount(), 1, 'Reactivation uses the existing Diary PDF')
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
      quoteLinkLaunchReadOnly: true, quoteLinkFictionalPdfAndAudit: true, quoteLinkViewerDelivery: true, quoteLinkConcurrentReuse: true, quoteLinkExplicitReactivation: true,
      unconfiguredRefreshMadeNoExternalRequest: true, mappingRevocation: true, lossListContextRetained: true }
    writeFileSync(path.join(evidence, 'http-acceptance.json'), JSON.stringify(result, null, 2))
    console.log('RGTools HTTP acceptance PASS: direct Loss Review save, Unknown outcome, exact Board 6 revision preservation, retry and staff access checks.')
  } finally {
    if (app.exitCode === null) { app.kill(); await new Promise(resolve => app.once('exit', resolve)) }
    closeSync(log)
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
