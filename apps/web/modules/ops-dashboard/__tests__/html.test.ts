// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderOpsScreen } from '../html'
import { parseOpsSubmission } from '../forms'
import { publicationFixture } from '@/modules/kanban/__tests__/publication-fixture'
import { reviewFixture } from '@/modules/loss-review/__tests__/ui-fixtures'
import { BOARD6_COLUMNS } from '@/modules/loss-review/board6'
import { emptyReviewValues, type LossDecision, type SaveDecisionInput } from '@/modules/loss-review/domain'

const context = { session: 'session<&"value', actionUrl: 'https://www.rgtools.co.nz/api/ops-dashboard/view', reviewerName: 'Fictional reviewer', canReviewLosses: true, scriptNonce: 'trusted-render-nonce', sessionExpiresAt: 1900000000 }
const documentFor = (html: string) => new DOMParser().parseFromString(html, 'text/html')
function nativeSubmission(element: HTMLFormElement) {
  const data = new FormData()
  for (const input of element.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input,select,textarea')) {
    if (!input.name || input.disabled || input instanceof HTMLInputElement && ['checkbox', 'radio'].includes(input.type) && !input.checked) continue
    data.append(input.name, input.value)
  }
  return parseOpsSubmission(data)
}
function previewInput(): SaveDecisionInput {
  const row = reviewFixture()
  return { jobUuid: row.jobUuid, expectedRevision: row.revision, expectedSnapshotId: row.snapshotId,
    requestId: '41200000-0000-4000-8000-000000000004', action: 'correct', values: row.suggestion!, evidenceIds: ['synthetic-note-1'],
    explanation: 'I compared the source and prior decision.', acknowledgedEvidence: true }
}
describe('ServiceM8 native Ops Dashboard HTML', () => {
  it('opens the Loss Review editor inside the queue with the active filter', () => {
    const row = reviewFixture()
    const doc = documentFor(renderOpsScreen({ view: 'loss-review', cases: [row], source: null,
      navigation: { view: 'loss-review', q: row.jobNumber }, editor: { view: 'loss-detail', row, returnTo: { view: 'loss-review', q: row.jobNumber, inline: true } } }, context))
    const correction = doc.querySelector<HTMLFormElement>('table[aria-label="Board 6 loss review queue"] form.review-form:has(input[name=action][value=correct])')!
    expect(correction?.querySelector<HTMLInputElement>('input[name=returnQ]')?.value).toBe(row.jobNumber)
    expect(correction?.querySelector<HTMLInputElement>('input[name=returnInline]')?.value).toBe('true')
  })
  it('keeps the loss source row as ten table cells and discloses publication metadata', () => {
    const row = reviewFixture({ board6: { sourceAsOf: '2026-12-02', cells: ['Source 0', 'Source 1', 'Source 2', 'Source 3', 'Source 4', 'Source 5', 'Source 6', 'Source 7', 'Source 8', 'Source 9'] } })
    const doc = documentFor(renderOpsScreen({ view: 'loss-detail', row }, context))
    const cells = doc.querySelectorAll('table[aria-label="Original Board 6 source row"] tbody td')
    expect(cells).toHaveLength(10)
    expect([...cells].every(cell => !cell.classList.contains('source-text'))).toBe(true)
    expect(doc.querySelector('details.source-details summary')?.textContent).toBe('Source and publication details')
  })
  it('shows mapped staff only their permitted Work Orders destination', () => {
    const document = documentFor(renderOpsScreen({ view: 'home' }, { ...context, canReviewLosses: false }))
    expect([...document.querySelectorAll('main button')].map(button => button.textContent)).toEqual(['Work Orders'])
    expect(document.querySelector('input[name=view][value=loss-review]')).toBeNull()
  })
  it('posts to the absolute approved endpoint from the ServiceM8 embedded frame', () => {
    const document = documentFor(renderOpsScreen({ view: 'home' }, context))
    expect(document.querySelector('form')?.getAttribute('action')).toBe('https://www.rgtools.co.nz/api/ops-dashboard/view')
    expect(renderOpsScreen({ view: 'home' }, { ...context, actionUrl: 'https://rgtools-git-dev-royalglass-debugs-projects.vercel.app/api/ops-dashboard/view' })).toContain('action="https://rgtools-git-dev-royalglass-debugs-projects.vercel.app/api/ops-dashboard/view"')
    for (const actionUrl of ['/api/ops-dashboard/view', 'http://www.rgtools.co.nz/api/ops-dashboard/view', 'https://evil.test/api/ops-dashboard/view',
      'https://www.rgtools.co.nz/api/other', 'https://www.rgtools.co.nz/api/ops-dashboard/view?session=secret', 'https://www.rgtools.co.nz/api/ops-dashboard/view#fragment',
      'https://user@www.rgtools.co.nz/api/ops-dashboard/view']) expect(() => renderOpsScreen({ view: 'home' }, { ...context, actionUrl })).toThrow()
  })
  it('lists exactly the two registered destinations with safe POST session navigation', () => {
    const html = renderOpsScreen({ view: 'home' }, context)
    const document = documentFor(html)
    expect(document.querySelectorAll('main form')).toHaveLength(2)
    expect(document.querySelector('h1')).toBeNull()
    expect(document.querySelector('header')).toBeNull()
    expect(document.title).toBe('RGTools')
    expect([...document.querySelectorAll('main button')].map(button => button.textContent)).toEqual(['Work Orders', 'Loss Review'])
    expect([...document.querySelectorAll('input[name=session]')].every(input => input.getAttribute('value') === context.session)).toBe(true)
    expect(html).toContain('https://platform.servicem8.com/sdk/1.0/sdk.css')
    expect(document.querySelector('iframe')).toBeNull()
    expect(document.querySelectorAll('script')).toHaveLength(1)
    expect(document.querySelector('script')?.getAttribute('nonce')).toBe(context.scriptNonce)
    expect(document.querySelector('form')?.getAttribute('action')).toBe(context.actionUrl)
    expect([...document.querySelectorAll('a')].some(link => link.href.includes('session'))).toBe(false)
  })
  it('escapes all source, reviewer, capability and hidden input content', () => {
    const attack = '"><img src=x onerror=alert(1)><script>bad()</script>'
    const row = reviewFixture({ customer: attack, site: attack, suggestion: { ...emptyReviewValues(), explanation: attack },
      evidence: [{ sourceId: attack, text: attack, basis: attack, evidenceDate: null, sourceReference: attack, synthetic: false }] })
    const document = documentFor(renderOpsScreen({ view: 'loss-detail', row }, { ...context, session: attack, reviewerName: attack }))
    expect(document.querySelectorAll('img,iframe')).toHaveLength(0)
    expect(document.querySelectorAll('script')).toHaveLength(1)
    expect(document.querySelector('script')?.textContent).not.toContain(attack)
    expect(document.querySelector('main')?.textContent).toContain(attack)
    expect(document.querySelector('input[name=session]')?.getAttribute('value')).toBe(attack)
    expect(document.querySelector('input[name=evidenceId]')?.getAttribute('value')).toBe(attack)
    expect([...document.querySelectorAll('*')].some(element => element.hasAttribute('onerror'))).toBe(false)
    expect(() => renderOpsScreen({ view: 'home' }, { ...context, actionUrl: 'javascript:alert(1)' })).toThrow()
  })
  it('retains exact Work Order columns/source strings and sibling materials during search', () => {
    const publication = publicationFixture(), parent = '41200000-0000-4000-8000-000000000011'
    publication.tables.jobs[0].id = parent
    const cells = publication.tables.products[0].cells
    cells[2] = 'Exact waiting\nline'; cells[3] = ''; cells[4] = '?'
    publication.tables.products = [
      { id: `${parent}:41200000-0000-4000-8000-000000000012`, cells: [...cells.slice(0, 1), 'Shower precise full billing source', ...cells.slice(2)] },
      { id: `${parent}:41200000-0000-4000-8000-000000000013`, cells: [...cells.slice(0, 1), 'Mirror sibling exact description', ...cells.slice(2)] },
    ]
    const document = documentFor(renderOpsScreen({ view: 'work-orders', latest: { version: 1, publication: { ...publication, schemaVersion: 1, board: 'work-orders', complete: true }, hash: 'fictional', receivedAt: '2026-12-02T00:00:00.000Z' }, navigation: { view: 'work-orders', q: 'Shower' } }, context))
    const tables = document.querySelectorAll('table')
    expect(tables[0].querySelectorAll('th')).toHaveLength(5)
    expect(tables[1].querySelectorAll('th')).toHaveLength(11)
    expect(tables[1].querySelectorAll('tbody tr')).toHaveLength(1)
    expect(tables[1].textContent).toContain('Mirror sibling exact description')
    expect(tables[1].querySelectorAll('tbody td')[2].textContent).toBe('Exact waiting\nline')
    expect(tables[1].querySelectorAll('tbody td')[3].textContent).toBe('')
    expect([...document.querySelectorAll('select[name=pageSize] option')].map(option => option.textContent)).toEqual(['5', '10', '20', '50'])
    expect([...document.querySelectorAll('select[name=itemsPageSize] option')].map(option => option.textContent)).toEqual(['5', '10', '20', '50'])
  })
  it('paginates the full Loss Review queue and navigates by UUID with all ten columns', () => {
    const cases = Array.from({ length: 6 }, (_, index) => reviewFixture({ jobNumber: `SYN${index}`, jobUuid: `41200000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      board6: { sourceAsOf: '2026-12-02', cells: [`SYN${index}`, 'Exact customer', 'Exact address', '', 'Date source', 'Effort source', '?', '', 'Source reason', 'Source step'] } }))
    const document = documentFor(renderOpsScreen({ view: 'loss-review', cases, source: null, navigation: { view: 'loss-review', page: 2, pageSize: 5 } }, context))
    expect([...document.querySelectorAll('th')].map(cell => cell.textContent)).toEqual([...BOARD6_COLUMNS])
    expect(document.querySelectorAll('tbody tr')).toHaveLength(1)
    const review = [...document.querySelectorAll('form')].find(element => element.querySelector('button')?.textContent === 'Review loss')!
    expect(nativeSubmission(review as HTMLFormElement).command).toMatchObject({ kind: 'navigate', navigation: { view: 'loss-detail', jobUuid: cases[5].jobUuid, returnTo: { view: 'loss-review', page: 2, pageSize: 5 } } })
    expect(document.querySelector('tbody')?.textContent).toContain('Source reason')
    expect(document.querySelector('tbody')?.textContent).toContain('Unreviewed suggestion:')
    expect(document.querySelector('tbody')?.textContent).toContain('Confirmed human reason: No confirmed decision')
    expect(document.querySelector('.table-scroll + .page-footer .page-count')?.textContent).toBe('Page 2 of 2')
    expect(document.querySelector('.page-meta select[name=pageSize]')).not.toBeNull()
    expect(document.querySelector('.page-navigation button:disabled')?.textContent).toBe('Next')
    expect(document.querySelector('main + footer nav button')?.textContent).toBe('Home — RGTools')
  })
  it('keeps Table A and B pages and sizes independent', () => {
    const publication = publicationFixture()
    publication.tables.jobs = Array.from({ length: 7 }, (_, index) => ({ id: `job${index}`, cells: [`Job ${index}`, 'Customer', '', '', '?'] }))
    publication.tables.products = Array.from({ length: 13 }, (_, index) => ({ id: `41200000-0000-4000-8000-${String(index + 1).padStart(12, '0')}:line`, cells: [`Job ${index}`, 'Balustrade source', '', '', '', '', '?', '', '', '', ''] }))
    const document = documentFor(renderOpsScreen({ view: 'work-orders', latest: { version: 1, publication: { ...publication, schemaVersion: 1, board: 'work-orders', complete: true }, hash: 'fictional', receivedAt: '2026-12-02T00:00:00.000Z' }, navigation: { view: 'work-orders', page: 2, pageSize: 5, itemsPage: 1, itemsPageSize: 10 } }, context))
    expect(document.querySelectorAll('table[aria-label="Every work order"] tbody tr')).toHaveLength(2)
    expect(document.querySelectorAll('table[aria-label="Due work order products"] tbody tr')).toHaveLength(10)
    const next = [...document.forms].find(form => form.querySelector('input[name=itemsPage][value="2"]'))!
    expect(nativeSubmission(next).command).toMatchObject({ kind: 'navigate', navigation: { page: 2, pageSize: 5, itemsPage: 2, itemsPageSize: 10 } })
    const size = document.querySelector<HTMLSelectElement>('.page-meta select[name=itemsPageSize]')!
    size.value = '20'
    expect(nativeSubmission(size.form!).command).toMatchObject({ kind: 'navigate', navigation: { page: 2, pageSize: 5, itemsPage: 1, itemsPageSize: 20 } })
  })
  it('shows publication history and exact before/after change details', () => {
    const event = { version: 1 as const, publisher: 'kanban-bot' as const, hash: 'fictional', publicationId: '41200000-0000-4000-8000-000000000020', sourceAsOf: '2026-12-02T00:00:00.000Z', generatedAt: '2026-12-02T00:01:00.000Z', receivedAt: '2026-12-02T00:02:00.000Z', outcome: 'published' as const, initial: false, tableCounts: { jobs: 7, products: 13 }, counts: { added: 0, removed: 0, changed: 1 }, changes: { added: [], removed: [], changed: [{ table: 'jobs' as const, id: 'job1', column: 3, label: 'Approx install date', before: 'Original\nsource', after: 'Revised & source' }] } }
    const document = documentFor(renderOpsScreen({ view: 'work-orders', latest: null, navigation: { view: 'work-orders', publication: event.publicationId }, history: { events: [{ ...event, id: event.publicationId }], hasNext: true }, selected: event }, context))
    expect(document.querySelector('section[aria-label="Publication changes"]')?.textContent).toContain('Original\nsource')
    expect(document.querySelector('section[aria-label="Publication changes"]')?.textContent).toContain('Revised & source')
    expect([...document.forms].some(form => form.querySelector('input[name=publication]')?.getAttribute('value') === event.publicationId)).toBe(true)
    expect(document.body.textContent).toContain('Older publications')
    expect(document.querySelector('form[data-ops-refresh] input[name=command]')?.getAttribute('value')).toBe('refresh-work-orders')
  })
  it('filters reviewed outcome/state and preserves the list context through detail and save', () => {
    const row = reviewFixture({ legacy: { ...emptyReviewValues(), outcome: 'Lost' }, reviewState: 'Confirmed' })
    const navigation = { view: 'loss-review' as const, q: 'Fictional', reviewState: 'Confirmed', outcome: 'Lost', page: 1, pageSize: 10 }
    const document = documentFor(renderOpsScreen({ view: 'loss-review', source: null, cases: [row, reviewFixture({ jobUuid: '41200000-0000-4000-8000-000000000030', jobNumber: 'OTHER' })], navigation }, context))
    expect(document.querySelectorAll('tbody tr')).toHaveLength(1)
    const detail = [...document.forms].find(form => form.querySelector('button')?.textContent === 'Review loss')!
    expect(nativeSubmission(detail).command).toMatchObject({ kind: 'navigate', navigation: { returnTo: navigation } })
    const input = previewInput()
    const preview = documentFor(renderOpsScreen({ view: 'loss-detail', row, returnTo: navigation, preview: { input, values: input.values, reviewState: 'Confirmed', token: 'bound-preview' } }, context))
    const save = [...preview.forms].find(form => form.querySelector('input[name=command][value=save]'))!
    expect(nativeSubmission(save)).toMatchObject({ returnTo: navigation, command: { kind: 'save', previewToken: 'bound-preview' } })
    const back = [...preview.forms].find(form => form.querySelector('button')?.textContent === 'Back to Loss Review')!
    expect(nativeSubmission(back).command).toEqual({ kind: 'navigate', navigation })
  })
  it('keeps source, suggested and confirmed reasons, legacy conflict and history separate', () => {
    const row = reviewFixture({ legacyConflict: true, needsRereview: true, inLatestPublication: false,
      legacy: { ...emptyReviewValues(), clientReason: 'Original staff reason' }, incomingLegacy: { ...emptyReviewValues(), clientReason: 'Incoming staff reason' } })
    const document = documentFor(renderOpsScreen({ view: 'loss-detail', row }, context))
    expect(document.body.textContent).toContain('Confirmed human decision')
    expect(document.body.textContent).toContain('No confirmed decision.')
    expect(document.body.textContent).toContain('Unreviewed suggestion')
    expect(document.body.textContent).toContain('Original staff reason')
    expect(document.body.textContent).toContain('Incoming staff reason')
    expect(document.body.textContent).toContain('New evidence needs review.')
    expect(document.body.textContent).toContain('Outside latest Kanban publication')
    expect(document.body.textContent).toContain('Decision history')
    expect(document.querySelector('a')?.getAttribute('href')).toBe(`https://go.servicem8.com/OpenJob/${row.jobUuid}`)
    expect(document.querySelector('input[name=action][value=confirm]')).toBeNull()
    expect(document.body.textContent).not.toContain('A supported suggestion is needed to confirm.')
  })
  it('offers Confirm suggestion only for an available supported suggestion', () => {
    const document = documentFor(renderOpsScreen({ view: 'loss-detail', row: reviewFixture() }, context))
    const confirm = document.querySelector('form:has(input[name=action][value=confirm])')
    expect(confirm?.closest('details')?.querySelector('summary')?.textContent).toBe('Confirm suggestion')
  })
  it('links a reviewed row directly to visible decision history, newest first', () => {
    const first: LossDecision = {
      id: 'first', revision: 1, action: 'correct', values: emptyReviewValues(), evidenceIds: [],
      explanation: 'First review', actorId: 'reviewer', reviewerName: 'Staff reviewer',
      reviewedAt: '2026-12-02T00:00:00.000Z', snapshotId: 'original',
    }
    const second = { ...first, id: 'second', revision: 2, explanation: 'Second review' }
    const row = reviewFixture({ decision: second, history: [first, second], revision: 2 })
    const navigation = { view: 'loss-review' as const, q: row.jobNumber, pageSize: 10 }
    const queue = { view: 'loss-review' as const, cases: [row], source: null, navigation }
    const openHistory = documentFor(renderOpsScreen(queue, context)).querySelector<HTMLFormElement>('form[data-open-loss-history]')!
    expect(openHistory.querySelector('button')?.textContent).toBe('View history (2)')
    expect(nativeSubmission(openHistory).command).toMatchObject({ kind: 'navigate', navigation: { view: 'loss-detail', jobUuid: row.jobUuid, returnTo: { ...navigation, inline: true } } })
    const editor = documentFor(renderOpsScreen({ ...queue, editor: { view: 'loss-detail', row } }, context))
    const history = editor.querySelector('#loss-decision-history')!
    expect(editor.querySelector('a[href="#loss-decision-history"]')?.textContent).toBe('View history (2)')
    expect(history.closest('details')).toBeNull()
    expect(history.querySelector('h2')?.textContent).toBe('Decision history (2)')
    expect([...history.querySelectorAll('summary')].map(summary => summary.textContent?.split(' · ')[0])).toEqual(['Revision 2', 'Revision 1'])
  })
  it('saves directly and offers Unknown as an outcome instead of a separate action', () => {
    const document = documentFor(renderOpsScreen({ view: 'loss-detail', row: reviewFixture() }, context))
    const correction = [...document.querySelectorAll('form')].find(element => element.querySelector('input[name=action]')?.getAttribute('value') === 'correct')!
    expect(correction.closest('details')?.querySelector('summary.btn-primary')?.textContent).toBe('Correct decision')
    expect(correction.querySelector('button[type=submit]')?.textContent).toBe('Save decision')
    expect(correction.querySelectorAll('textarea')).toHaveLength(1)
    correction.querySelector<HTMLTextAreaElement>('textarea[name=explanation]')!.value = 'Client confirmed the budget issue.'
    expect(nativeSubmission(correction as HTMLFormElement).command).toMatchObject({ kind: 'save-review', input: { action: 'correct', explanation: 'Client confirmed the budget issue.', values: { clientReason: 'Price / budget', explanation: 'Client confirmed the budget issue.', reviewerAndDate: '' } } })
    expect(correction.querySelector('select[name=outcome] option[value=Unknown]')).not.toBeNull()
    expect(document.querySelector('input[name=action][value=keep_unknown]')).toBeNull()
    expect(document.querySelector('input[name=command][value=preview]')).toBeNull()
  })
  it('saves only the signed preview token and retains an editable draft separately', () => {
    const row = reviewFixture(), input = previewInput()
    const document = documentFor(renderOpsScreen({ view: 'loss-detail', row, preview: { input, values: input.values, reviewState: 'Confirmed', token: 'signed<&"preview' } }, context))
    const save = [...document.querySelectorAll('form')].find(element => element.querySelector('input[name=command]')?.getAttribute('value') === 'save')!
    expect([...save.querySelectorAll('input')].map(element => element.name)).toEqual(['session', 'command', 'previewToken'])
    expect(nativeSubmission(save as HTMLFormElement)).toEqual({ session: context.session, command: { kind: 'save', previewToken: 'signed<&"preview' } })
    expect(document.body.textContent).toContain('Before — saved staff values')
    expect(document.body.textContent).toContain('After — proposed values')
    expect(document.body.textContent).toContain('Edit retained draft')
    const edit = [...document.querySelectorAll('form')].find(element => element.querySelector('input[name=command]')?.getAttribute('value') === 'save-review')!
    expect(nativeSubmission(edit as HTMLFormElement).command).toEqual({ kind: 'save-review', input })
  })
  it('shows actual empty states and retains stale drafts without automatic saving', () => {
    expect(documentFor(renderOpsScreen({ view: 'work-orders', latest: null, navigation: { view: 'work-orders' } }, context)).body.textContent).toContain('No Kanban publication received yet.')
    const input = previewInput(), row = reviewFixture({ revision: input.expectedRevision + 1 })
    const document = documentFor(renderOpsScreen({ view: 'loss-detail', row, draft: input, error: 'Saved source changed.' }, context))
    expect(document.querySelector('[role=alert]')?.textContent).toBe('Saved source changed.')
    expect(document.body.textContent).toContain('Your original draft is retained')
    expect(document.body.textContent).toContain('Cancel and discard draft')
    expect(document.querySelector('input[name=expectedRevision]')?.getAttribute('value')).toBe(String(input.expectedRevision))
    expect(document.querySelector('input[name=previewToken]')).toBeNull()
  })
})
