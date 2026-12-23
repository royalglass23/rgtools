import { randomUUID } from 'node:crypto'
import { filterPublishedOutput, TABLE_A_SOURCE_HEADERS, TABLE_B_SOURCE_HEADERS } from '@/modules/kanban/published-output'
import { filterPublishedGroups, groupPublishedProducts } from '@/modules/kanban/grouped-published-output'
import { BOARD6_COLUMNS } from '@/modules/loss-review/board6'
import { CATEGORIES, EVIDENCE_BASES, OUTCOMES, UUID, canConfirm, currentReviewValues, hasLegacyEntry,
  type DecisionAction, type LossReviewCase, type LossReviewValues, type SaveDecisionInput } from '@/modules/loss-review/domain'
import { OPS_DASHBOARDS, OPS_REVIEW_OUTCOMES, OPS_REVIEW_STATES, type OpsLossNavigation, type OpsNavigation, type OpsRenderContext, type OpsScreen } from './contracts'
import { OPS_CLIENT_SCRIPT } from './client'
import { OPS_STYLES } from './styles'
import { parseOverviewPaging, type EngagementPreview } from '@/modules/quote-tracker/overview'
import { parseTrackedIn, TRACKED_PERIODS, trackedPeriodLabel } from '@/modules/quote-tracker/quote-period'
import { parseQuoteListFilters } from '@/modules/quote-tracker/list-filters'
import { QUOTE_PROGRESS_GROUPS } from '@/modules/quote-tracker/quote-progress'
import { formatCurrency, formatDuration } from '@/modules/quote-tracker/presentation'
import { quoteSearchParams } from './quote-navigation'

const escape = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
const hidden = (name: string, value: unknown) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`
const actionLabels: Record<DecisionAction, string> = { confirm: 'Confirm', correct: 'Correct', keep_unknown: 'Keep Unknown' }
const valueLabels: [keyof LossReviewValues, string][] = [['outcome', 'Outcome'], ['clientReason', 'Client reason'], ['internalReason', 'Internal decline reason'],
  ['explanation', 'Short explanation'], ['evidenceBasis', 'Evidence basis'], ['sourceAndDate', 'Source and evidence date'], ['reviewerAndDate', 'Reviewer and date'], ['nextCheck', 'Next check']]
const supplied = (value: unknown) => value === null || value === undefined || value === '' ? 'Not supplied' : typeof value === 'object' ? JSON.stringify(value) : String(value)

function form(context: OpsRenderContext, command: string, fields: string, body: string, className = '', attributes = '') {
  return `<form method="post" action="${escape(context.actionUrl)}" class="${escape(className)}"${attributes}>${hidden('session', context.session)}${hidden('command', command)}${fields}${body}</form>`
}
function returnFields(returnTo?: OpsLossNavigation) {
  if (!returnTo) return ''
  return Object.entries(returnTo).filter(([key]) => key !== 'view').map(([key, value]) => hidden(`return${key[0].toUpperCase()}${key.slice(1)}`, value)).join('')
}
function navigationFields(target: OpsNavigation) {
  return Object.entries(target).filter(([key]) => key !== 'returnTo').map(([key, value]) => hidden(key, value)).join('') + returnFields(target.returnTo)
}
function navigation(context: OpsRenderContext, target: OpsNavigation, label: string, className = '', content = '', current = false) {
  return form(context, 'navigate', navigationFields(target), `<button type="submit" class="btn btn-default ${escape(className)}"${current ? ' aria-current="true"' : ''}>${content || escape(label)}</button>`, 'navigation-form')
}
function jobLink(uuid: string) {
  return UUID.test(uuid) ? `<a href="https://go.servicem8.com/OpenJob/${escape(uuid.toLowerCase())}" target="_blank" rel="noopener noreferrer">Open job in ServiceM8</a>` : ''
}
function valuesTable(values: LossReviewValues | Record<string, unknown>) {
  return `<dl class="values">${valueLabels.map(([key, label]) => `<dt>${label}</dt><dd>${escape(supplied(values[key]))}</dd>`).join('')}</dl>`
}
function sourceInfo(source: { sourceAsOf: string; generatedAt: string | null; receivedAt: string; coverage?: string; boardDate?: string }) {
  return `<div class="source-freshness">${source.boardDate ? `Board date: ${escape(source.boardDate)}` : `Source cutoff: ${escape(source.sourceAsOf)}`}</div><details class="source-details"><summary>Source and publication details</summary><dl class="values"><dt>Source cutoff</dt><dd>${escape(source.sourceAsOf)}</dd><dt>Generated</dt><dd>${escape(supplied(source.generatedAt))}</dd><dt>Received</dt><dd>${escape(source.receivedAt)}</dd></dl>${source.coverage ? `<p>Coverage: ${escape(source.coverage)}</p>` : ''}</details>`
}
const PAGE_SIZES = [5, 10, 20, 50]
function pageState(nav: OpsNavigation, count: number, itemCount = 0) {
  const size = PAGE_SIZES.includes(nav.pageSize ?? 5) ? nav.pageSize ?? 5 : 5
  const itemsSize = PAGE_SIZES.includes(nav.itemsPageSize ?? 5) ? nav.itemsPageSize ?? 5 : 5
  const pages = Math.max(1, Math.ceil(count / size)), itemPages = Math.max(1, Math.ceil(itemCount / itemsSize))
  return { size, itemsSize, pages, itemPages, page: Math.min(Math.max(1, Math.trunc(nav.page ?? 1)), pages), itemsPage: Math.min(Math.max(1, Math.trunc(nav.itemsPage ?? 1)), itemPages) }
}
function controls(context: OpsRenderContext, nav: OpsNavigation, size: number) {
  const selection = (name: string, label: string, choices: readonly string[], current: string, all: string) => `<label>${label}<select name="${name}"><option value="">${all}</option>${choices.map(value => `<option value="${escape(value)}"${value === current ? ' selected' : ''}>${escape(value)}</option>`).join('')}</select></label>`
  return form(context, 'navigate', hidden('view', nav.view) + hidden('page', 1) + hidden('pageSize', size) + (nav.view === 'work-orders' ? hidden('itemsPage', 1) + hidden('itemsPageSize', nav.itemsPageSize ?? 5) : ''),
    `<label>Search<input type="search" name="q" maxlength="100" value="${escape(nav.q ?? '')}"></label>${nav.view === 'loss-review' ? selection('reviewState', 'Review state', OPS_REVIEW_STATES, nav.reviewState ?? '', 'All review states') + selection('outcome', 'Review outcome', OPS_REVIEW_OUTCOMES, nav.outcome ?? '', 'All outcomes') : ''}<button type="submit" class="btn btn-default">Apply</button>`, 'toolbar filter-toolbar')
}
type PageKey = 'page' | 'itemsPage' | 'attentionPage' | 'activityPage' | 'changePage'
type PageSizeKey = 'pageSize' | 'itemsPageSize' | 'attentionSize' | 'activitySize'
function pageSizeControl(context: OpsRenderContext, nav: OpsNavigation, pageKey: PageKey, sizeKey: PageSizeKey, size: number, label: string) {
  const fields = Object.entries({ ...nav, [pageKey]: 1 }).filter(([name]) => name !== sizeKey && name !== 'returnTo').map(([name, value]) => hidden(name, value)).join('')
  return form(context, 'navigate', fields, `<label>Page size<select name="${sizeKey}" aria-label="${escape(label)}">${PAGE_SIZES.map(value => `<option value="${value}"${value === size ? ' selected' : ''}>${value}</option>`).join('')}</select></label><button type="submit" aria-label="Apply ${escape(label)}">Apply</button>`, 'page-size-control')
}
function pageFooter(label: string, buttons: string, count: string, sizeControl = '') {
  return `<div class="page-footer"><nav class="page-navigation" aria-label="${escape(label)}">${buttons}</nav><div class="page-meta"><span class="page-count">${escape(count)}</span>${sizeControl}</div></div>`
}
function pager(context: OpsRenderContext, nav: OpsNavigation, key: PageKey, current: number, total: number, label: string, sizeControl = '', countPrefix = '') {
  const previous = current > 1 ? navigation(context, { ...nav, [key]: current - 1 }, 'Previous') : '<button type="button" disabled>Previous</button>'
  const next = current < total ? navigation(context, { ...nav, [key]: current + 1 }, 'Next') : '<button type="button" disabled>Next</button>'
  return pageFooter(label, previous + next, `${countPrefix}Page ${current} of ${total}`, sizeControl)
}
function table(headers: readonly string[], rows: string, label: string) {
  return `<div class="table-scroll"><table aria-label="${escape(label)}"><thead><tr>${headers.map(header => `<th scope="col">${escape(header)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`
}
function publicationHistory(screen: Extract<OpsScreen, { view: 'work-orders' }>, context: OpsRenderContext, nav: OpsNavigation) {
  const history = screen.history ?? { events: [], hasNext: false }, selected = screen.selected
  const historyPage = nav.historyPage ?? 1
  const entries = history.events.map(event => {
    const description = event.outcome === 'published' ? event.initial ? `Initial snapshot: ${event.tableCounts.jobs} Table A rows, ${event.tableCounts.products} Table B rows`
      : `${event.counts.added} rows added, ${event.counts.removed} removed, ${event.counts.changed} fields changed`
      : event.outcome === 'no_change' ? 'No changes' : event.outcome === 'stale' ? 'Rejected older snapshot' : 'Rejected conflicting snapshot timing'
    return `<li>${navigation(context, { ...nav, publication: event.id, changePage: 1 }, event.receivedAt)} · ${escape(description)}<p>Source ${escape(event.sourceAsOf)} · Generated ${escape(event.generatedAt)} (UTC)</p></li>`
  }).join('')
  let detail = ''
  if (selected) {
    const changes = [
      ...(selected.changes?.added ?? []).map(row => ({ label: `Added row · Table ${row.table === 'jobs' ? 'A' : 'B'} · ${row.id}`, before: '', after: row.cells.join('\n') })),
      ...(selected.changes?.removed ?? []).map(row => ({ label: `Removed row · Table ${row.table === 'jobs' ? 'A' : 'B'} · ${row.id}`, before: row.cells.join('\n'), after: '' })),
      ...(selected.changes?.changed ?? []).map(field => ({ label: `Table ${field.table === 'jobs' ? 'A' : 'B'} · ${field.id} · ${field.label}`, before: field.before, after: field.after })),
    ]
    const pages = Math.max(1, Math.ceil(changes.length / 50)), page = Math.min(nav.changePage ?? 1, pages)
    detail = `<section aria-label="Publication changes"><h3>Publication ${escape(selected.publicationId)}</h3>${changes.length
      ? `<ul>${changes.slice((page - 1) * 50, page * 50).map(change => `<li><strong>${escape(change.label)}</strong><dl><dt>Before</dt><dd>${escape(change.before || '(blank)')}</dd><dt>After</dt><dd>${escape(change.after || '(blank)')}</dd></dl></li>`).join('')}</ul>${pager(context, nav, 'changePage', page, pages, 'Publication change pages')}`
      : `<p>${selected.outcome === 'published' || selected.outcome === 'no_change' ? 'No row or field changes.' : 'This publication did not replace the stored snapshot.'}</p>`}</section>`
  }
  const historyButtons = (historyPage > 1 ? navigation(context, { ...nav, historyPage: historyPage - 1 }, 'Newer publications') : '')
    + (history.hasNext && historyPage < 1000 ? navigation(context, { ...nav, historyPage: historyPage + 1 }, 'Older publications') : '')
  return `<section><h2>Publication history</h2>${entries ? `<ol>${entries}</ol>` : '<p>No publications received yet.</p>'}${historyButtons ? pageFooter('Publication history pages', historyButtons, `Page ${historyPage}`) : ''}${detail}</section>`
}
function materialPreview(id: string, label: string, description: string) {
  return `<button type="button" class="material-trigger" data-preview-trigger aria-haspopup="dialog" aria-expanded="false" aria-controls="${id}" aria-label="View material description: ${escape(label)}">${escape(label)}</button><div id="${id}" class="ops-preview" data-preview-panel role="dialog" tabindex="-1" aria-labelledby="${id}-title" hidden><div class="preview-heading"><h3 id="${id}-title">Material description</h3><button type="button" data-preview-close aria-label="Close materials preview">Close</button></div><p class="source-text">${escape(description || label)}</p></div>`
}
function workOrders(screen: Extract<OpsScreen, { view: 'work-orders' }>, context: OpsRenderContext) {
  const publication = screen.latest?.publication
  const source = { jobs: publication?.tables.jobs.map(row => ({ key: row.id, cells: row.cells })) ?? [], products: publication?.tables.products.map(row => ({ key: row.id, cells: row.cells })) ?? [] }
  const q = screen.navigation.q ?? '', jobs = filterPublishedOutput(source, q).jobs, groups = filterPublishedGroups(groupPublishedProducts(source), q)
  const state = pageState(screen.navigation, jobs.length, groups.length)
  const nav: OpsNavigation = { ...screen.navigation, view: 'work-orders', q, page: state.page, itemsPage: state.itemsPage, pageSize: state.size, itemsPageSize: state.itemsSize }
  const jobRows = jobs.slice((state.page - 1) * state.size, state.page * state.size).map(row => `<tr>${row.cells.map((cell, index) => `<td><span class="source-text">${escape(cell)}</span>${index === 0 ? jobLink(row.key) : ''}</td>`).join('')}</tr>`).join('')
  const productRows = groups.slice((state.itemsPage - 1) * state.itemsSize, state.itemsPage * state.itemsSize).map(row => `<tr>${row.cells.map((cell, index) => `<td>${index === 1 ? row.materials.map((item, materialIndex) => materialPreview(`material-${state.itemsPage}-${groups.indexOf(row)}-${materialIndex}`, item.label, item.description)).join('') + `<details class="source-fallback"><summary>Full source row</summary><div class="source-text">${escape(cell)}</div></details>` : `<span class="source-text">${escape(cell)}</span>`}</td>`).join('')}</tr>`).join('')
  return `<h1>Work Orders</h1>${screen.latest && publication ? sourceInfo({ sourceAsOf: publication.sourceAsOf, generatedAt: publication.generatedAt, receivedAt: screen.latest.receivedAt }) + `<p>Stored Kanban publication: ${escape(publication.publicationId)}. These source fields are read-only.</p>` : '<p>No Kanban publication received yet.</p>'}${form(context, 'refresh-work-orders', '', '<button type="submit" class="btn btn-default">Request update</button>', '', ' data-ops-refresh')}${controls(context, nav, state.size)}
    <section><h2>Table A — Every work order</h2>${table(TABLE_A_SOURCE_HEADERS, jobRows, 'Every work order')}${!jobs.length ? '<p>No matching work orders.</p>' : ''}${pager(context, nav, 'page', state.page, state.pages, 'Work Order pages', pageSizeControl(context, nav, 'page', 'pageSize', state.size, 'Table A page size'))}</section>
    <section><h2>Table B — Due within 3 weeks</h2>${table(TABLE_B_SOURCE_HEADERS, productRows, 'Due work order products')}${!groups.length ? '<p>No matching product rows.</p>' : ''}${pager(context, nav, 'itemsPage', state.itemsPage, state.itemPages, 'Product pages', pageSizeControl(context, nav, 'itemsPage', 'itemsPageSize', state.itemsSize, 'Table B page size'))}</section>
    ${publicationHistory(screen, context, nav)}`
}
function reasonSummary(row: LossReviewCase) {
  return `<details><summary>Review context</summary><p><strong>Unreviewed suggestion:</strong> ${escape(row.suggestion?.clientReason ?? 'No supported suggestion')}</p><p><strong>Confirmed human reason:</strong> ${escape(row.decision ? row.decision.values.clientReason : 'No confirmed decision')}</p>${hasLegacyEntry(row.legacy) ? `<p><strong>Existing staff entry:</strong> ${escape(supplied(row.legacy.clientReason))}</p>` : ''}<p>${escape(row.reviewState)}</p>${row.needsRereview ? '<p>New evidence needs review. Existing decision retained.</p>' : ''}</details>`
}
function lossQueue(screen: Extract<OpsScreen, { view: 'loss-review' }>, context: OpsRenderContext) {
  const q = (screen.navigation.q ?? '').trim().toLocaleLowerCase('en-NZ')
  const rows = screen.cases.filter(row => (!q || [row.jobNumber, row.customer, row.site, row.board6?.cells[1], row.board6?.cells[2]].some(value => value?.toLocaleLowerCase('en-NZ').includes(q)))
    && (!screen.navigation.reviewState || row.reviewState === screen.navigation.reviewState)
    && (!screen.navigation.outcome || (row.decision?.values.outcome ?? row.legacy.outcome ?? 'Unknown') === screen.navigation.outcome))
  const state = pageState(screen.navigation, rows.length), nav: OpsLossNavigation = { view: 'loss-review', q: screen.navigation.q ?? '', page: state.page, pageSize: state.size, reviewState: screen.navigation.reviewState ?? '', outcome: screen.navigation.outcome ?? '' }
  const visible = rows.slice((state.page - 1) * state.size, state.page * state.size)
  const editor = screen.editor
  const editorRow = editor ? `<tr><td colspan="10"><div class="inline-loss-editor" tabindex="-1" data-inline-loss-editor>${lossDetail(editor, context, nav)}</div></td></tr>` : ''
  const sourceRows = visible.map(row => {
    const target = { view: 'loss-detail' as const, jobUuid: row.jobUuid, returnTo: { ...nav, inline: true as const } }
    const editing = editor?.row.jobUuid === row.jobUuid
    const historyLink = row.history.length ? editing
      ? `<a class="loss-history-link" href="#loss-decision-history">View history (${row.history.length})</a>`
      : form(context, 'navigate', navigationFields(target), `<button type="submit" class="btn">View history (${row.history.length})</button>`, 'navigation-form', ' data-open-loss-history') : ''
    const review = `<div class="loss-row-actions">${editing ? '<span>Editing</span>' : navigation(context, target, 'Review loss', 'loss-review-trigger')}${historyLink}</div>`
    if (!row.board6) return `<tr><td colspan="10"><p>${escape([row.jobNumber, row.customer, row.site].filter(Boolean).join(' · '))}</p><p>No Board 6 row supplied. Review history retained.</p>${reasonSummary(row)}${review}</td></tr>`
    return `<tr>${row.board6.cells.map((cell, index) => `<td><span class="source-text">${escape(cell)}</span>${index === 8 ? reasonSummary(row) : ''}${index === 9 ? `${row.inLatestPublication === false ? '<p>Outside latest publication — history retained.</p>' : ''}${review}` : ''}</td>`).join('')}</tr>`
  }).map((markup, index) => markup + (editor?.row.jobUuid === visible[index].jobUuid ? editorRow : '')).join('')
    + (editor && !visible.some(row => row.jobUuid === editor.row.jobUuid) ? editorRow : '')
  return `<h1>Loss Review</h1>${screen.source ? sourceInfo(screen.source) : '<p>No accepted Kanban Board 6 publication is recorded.</p>'}<p>Reminders on hold. Source evidence and human decisions are separate.</p>${controls(context, nav, state.size)}${table(BOARD6_COLUMNS, sourceRows, 'Board 6 loss review queue')}${!rows.length ? '<p>No matching review cases.</p>' : ''}${pager(context, nav, 'page', state.page, state.pages, 'Loss review pages', pageSizeControl(context, nav, 'page', 'pageSize', state.size, 'Loss review page size'))}`
}
function draftFor(row: LossReviewCase, action: 'correct' | 'confirm'): SaveDecisionInput {
  const current = currentReviewValues(row), protectedEntry = row.decision || hasLegacyEntry(row.legacy)
  let values = current
  if (action === 'confirm' || action === 'correct' && !protectedEntry) values = row.suggestion ?? current
  return { jobUuid: row.jobUuid, expectedRevision: row.revision, expectedSnapshotId: row.snapshotId, requestId: randomUUID(), action,
    values: { ...values, reviewerAndDate: '' }, evidenceIds: row.evidence.filter(source => action !== 'correct' || row.decision?.evidenceIds.includes(source.sourceId)).map(source => source.sourceId), explanation: '', acknowledgedEvidence: false }
}
function select(name: string, label: string, choices: readonly string[], value: string) {
  return `<label>${escape(label)}<select name="${escape(name)}">${[...new Set([...choices, value])].map(choice => `<option value="${escape(choice)}"${choice === value ? ' selected' : ''}>${escape(choice)}</option>`).join('')}</select></label>`
}
function reviewGroup(outcomes: readonly string[], label: string, content: string) {
  return `<fieldset data-review-outcomes="${escape(outcomes.join('|'))}"><legend>${escape(label)}</legend>${content}</fieldset>`
}
function reviewForm(row: LossReviewCase, draft: SaveDecisionInput, context: OpsRenderContext, returnTo?: OpsLossNavigation) {
  const { action, values } = draft
  const base = ['jobUuid', 'expectedRevision', 'expectedSnapshotId', 'requestId', 'action'].map(key => hidden(key, draft[key as keyof SaveDecisionInput])).join('')
  const editable = action === 'correct'
  const fixedValues = action === 'confirm' ? valuesTable(values) : values.outcome !== 'Unknown' ? `<p>Outcome stays ${escape(values.outcome)}.</p>` : ''
  const fields = editable ? select('outcome', 'Outcome', OUTCOMES, values.outcome)
    + reviewGroup(['Lost'], 'Why the client declined', select('clientReason', 'Loss reason', [...CATEGORIES, 'Unknown'], values.clientReason))
    + reviewGroup(['RG declined / no quote'], 'Why we declined', `<label>Internal reason<input name="internalReason" maxlength="8000" value="${escape(values.internalReason)}"></label>`)
    + `<label>Review note<textarea name="explanation" rows="3" maxlength="8000" required>${escape(values.explanation)}</textarea></label>`
    : ['outcome', 'clientReason', 'internalReason', 'evidenceBasis', 'explanation', 'sourceAndDate'].map(key => hidden(key, values[key as keyof LossReviewValues])).join('') + fixedValues
  const dateRequired = ['No response', 'On hold'].includes(values.outcome)
  const nextCheck = editable || dateRequired ? `<label>Next check (review date only)<input type="date" name="nextCheck" value="${escape(values.nextCheck ?? '')}"${dateRequired ? ' required' : ''}></label>` : hidden('nextCheck', values.nextCheck ?? '')
  const options = row.evidence.map(source => `<label class="check"><input type="checkbox" name="evidenceId" value="${escape(source.sourceId)}"${draft.evidenceIds.includes(source.sourceId) ? ' checked' : ''}>${escape(source.sourceId)} · ${escape(source.evidenceDate ?? 'Date unavailable')}</label>`).join('')
  const acknowledgement = `<label class="check"><input type="checkbox" name="acknowledgedEvidence"${draft.acknowledgedEvidence ? ' checked' : ''}${values.outcome !== 'Unknown' && !editable ? ' required' : ''}>I checked the supporting evidence.</label>`
  const evidence = editable ? reviewGroup(OUTCOMES.filter(outcome => outcome !== 'Unknown'), 'Supporting evidence', row.evidence.length
    ? select('evidenceBasis', 'Evidence type', EVIDENCE_BASES, values.evidenceBasis) + `<label>Source and date<input name="sourceAndDate" maxlength="8000" value="${escape(values.sourceAndDate)}"></label>${options}${acknowledgement}`
    : '<p>No supporting evidence is available. Choose Unknown to record what you know in the review note.</p>')
    : values.outcome !== 'Unknown' ? `<fieldset><legend>Supporting evidence</legend>${options}${acknowledgement}</fieldset>` : ''
  const explanation = action === 'keep_unknown' ? `<label>Review note<textarea name="decisionExplanation" rows="3" maxlength="8000" required>${escape(draft.explanation)}</textarea></label>`
    : editable && draft.explanation && draft.explanation !== values.explanation ? `<details><summary>Earlier correction note</summary><label>Correction note<textarea name="decisionExplanation" rows="3" maxlength="8000" required>${escape(draft.explanation)}</textarea></label></details>` : ''
  return form(context, 'save-review', base + returnFields(returnTo), `<fieldset><legend>${actionLabels[action]}</legend>${fields}${explanation}${nextCheck}${evidence}<button type="submit" class="btn btn-primary">Save decision</button></fieldset>`, 'review-form', editable ? ' data-correction-form' : '')
}
function lossDetail(screen: Extract<OpsScreen, { view: 'loss-detail' }>, context: OpsRenderContext, inlineQueue?: OpsLossNavigation) {
  const { row } = screen
  const back = navigation(context, inlineQueue ?? screen.returnTo ?? { view: 'loss-review' }, inlineQueue ? 'Close review' : 'Back to Loss Review')
  const cancelTarget: OpsNavigation = inlineQueue ?? { view: 'loss-detail', jobUuid: row.jobUuid, returnTo: screen.returnTo }
  const evidence = `<section><h2>Evidence</h2>${row.evidence.length ? row.evidence.map(source => `<article><h3>${escape(source.sourceId)}</h3><p>${source.synthetic ? 'Synthetic example · ' : ''}Evidence date: ${escape(source.evidenceDate ?? 'Not supplied')} · Basis: ${escape(source.basis)}</p><p>Source reference: ${escape(supplied(source.sourceReference))}</p><p class="source-text">${escape(source.text?.trim() ? source.text : 'Original source body unavailable.')}</p></article>`).join('') : '<p>No source bodies were supplied. Choose Unknown when the reason cannot be established.</p>'}</section>`
  let editor: string
  if (screen.preview) {
    const { preview } = screen
    editor = `<section><h2>Preview decision</h2><div class="comparison"><section><h3>Before — saved staff values</h3>${valuesTable(currentReviewValues(row))}</section><section><h3>After — proposed values</h3>${valuesTable(preview.values)}</section></div><p>${escape(preview.reviewState)}</p>${preview.input.explanation && preview.input.explanation !== preview.values.explanation ? `<p>Review explanation: ${escape(preview.input.explanation)}</p>` : ''}<div class="review-footer">${form(context, 'save', hidden('previewToken', preview.token) + returnFields(screen.returnTo), '<button type="submit" class="btn btn-primary">Save decision</button>')}${navigation(context, cancelTarget, 'Cancel preview and discard draft')}</div><details class="review-action"><summary class="btn">Edit retained draft</summary>${reviewForm(row, preview.input, context, screen.returnTo)}</details></section>`
  } else if (screen.draft) {
    const changed = screen.draft.expectedRevision !== row.revision || screen.draft.expectedSnapshotId !== row.snapshotId
    editor = `<section><h2>Retained review draft</h2>${changed ? '<p role="alert">The saved review or source changed. Your original draft is retained; cancel and reopen the current review to reconcile before saving.</p>' : ''}${reviewForm(row, screen.draft, context, screen.returnTo)}${navigation(context, cancelTarget, 'Cancel and discard draft')}</section>`
  } else {
    const actions = canConfirm(row) ? ['correct', 'confirm'] as const : ['correct'] as const
    editor = `<section><h2>Review decision</h2>${row.evidence.length ? '' : '<p>No supporting evidence is available for this job. Choose Unknown under Outcome when the reason can’t be established.</p>'}${actions.map(action =>
      `<details class="review-action" name="loss-review-action"><summary class="btn${action === 'correct' ? ' btn-primary' : ''}">${action === 'correct' ? 'Correct decision' : 'Confirm suggestion'}</summary>${reviewForm(row, draftFor(row, action), context, screen.returnTo)}</details>`
    ).join('')}</section>`
  }
  const history = `<section id="loss-decision-history" class="review-history" tabindex="-1"><h2>Decision history${row.history.length ? ` (${row.history.length})` : ''}</h2>${row.history.length ? row.history.slice().reverse().map(decision => `<details><summary>Revision ${decision.revision} · ${escape(decision.values.outcome)} · ${escape(decision.reviewerName)} · ${escape(quoteDate(new Date(decision.reviewedAt)))}</summary><p>Action: ${escape(decision.action)} · Snapshot: ${escape(decision.snapshotId)}</p>${valuesTable(decision.values)}<p>Review explanation: ${escape(supplied(decision.explanation))}</p><p>Evidence: ${escape(decision.evidenceIds.join('; '))}</p></details>`).join('') : '<p>No human decision revisions recorded.</p>'}</section>`
  return `${back}${inlineQueue ? `<h2>Review · ${escape(row.jobNumber)}</h2>` : `<h1>Loss Review · ${escape(row.jobNumber)}</h1>`}<p>${escape([row.customer, row.site].filter(Boolean).join(' · '))}</p>${jobLink(row.jobUuid)}${screen.error ? `<p role="alert">${escape(screen.error)}</p>` : ''}${screen.notice ? `<p role="status">${escape(screen.notice)}</p>` : ''}${inlineQueue ? '' : sourceInfo({ sourceAsOf: row.sourceAsOf, generatedAt: row.generatedAt, receivedAt: row.publicationReceivedAt ?? row.importedAt, coverage: row.coverage, boardDate: row.board6?.sourceAsOf })}<p>Reminders on hold.</p>${row.inLatestPublication === false ? '<p>Outside latest Kanban publication — history retained.</p>' : ''}${row.needsRereview ? '<p role="status">New evidence needs review. Existing staff decision retained.</p>' : ''}
    ${row.board6 && !inlineQueue ? `<section><h2>Original Board 6 source row</h2>${table(BOARD6_COLUMNS, `<tr>${row.board6.cells.map(cell => `<td><span class="source-text">${escape(cell)}</span></td>`).join('')}</tr>`, 'Original Board 6 source row')}</section>` : ''}
    ${row.legacyConflict ? `<section><h2>Staff entry reconciliation</h2><p>The incoming staff entry differs. Use Correct after comparing both entries.</p><div class="comparison"><section><h3>Original staff entry</h3>${valuesTable(row.legacy)}</section><section><h3>Incoming staff entry</h3>${valuesTable(row.incomingLegacy)}</section></div></section>` : ''}
    ${editor}${history}<details class="review-context"><summary>Source evidence and review details</summary><p>Snapshot: ${escape(row.snapshotId)}</p><div class="comparison"><section><h2>Confirmed human decision</h2>${row.decision ? `<p>${escape(row.reviewState)} · ${escape(row.decision.reviewerName)} · ${escape(row.decision.reviewedAt)}</p>${valuesTable(row.decision.values)}` : `<p>No confirmed decision.${hasLegacyEntry(row.legacy) ? ' Existing staff entry — verification pending.' : ''}</p>${hasLegacyEntry(row.legacy) ? valuesTable(row.legacy) : ''}`}</section><section><h2>Unreviewed suggestion</h2>${row.suggestion ? valuesTable({ ...row.suggestion, reviewerAndDate: '' }) : '<p>No supported suggestion. The reason remains Unknown.</p>'}${row.uncertainty.length ? `<ul>${row.uncertainty.map(value => `<li>${escape(value)}</li>`).join('')}</ul>` : ''}</section></div>${evidence}</details>`
}

/** Dedicated ServiceM8 presentation; signed capabilities stay in POST forms. */
const quoteDate = (date: Date | null) => date ? new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', dateStyle: 'medium', timeStyle: 'short' }).format(date) : 'Not recorded'
function quoteNavigation(target: OpsNavigation): OpsNavigation {
  if (target.view === 'quote-tracker') return { view: 'quote-tracker',
    ...(target.trackedIn ? { trackedIn: target.trackedIn } : {}),
    ...(target.activityPage ? { activityPage: target.activityPage } : {}), ...(target.activitySize ? { activitySize: target.activitySize } : {}),
    ...(target.attentionPage ? { attentionPage: target.attentionPage } : {}), ...(target.attentionSize ? { attentionSize: target.attentionSize } : {}),
  }
  const navigation = { ...target }
  delete navigation.quoteId
  delete navigation.quoteFrom
  return navigation
}
function engagementPreview(preview: EngagementPreview) {
  return `<details class="engagement-details"><summary>Engagement details</summary><dl class="values"><dt>Total opens</dt><dd>${escape(preview.totalOpens)}</dd><dt>Unique viewers</dt><dd>${escape(preview.uniqueSessions)}</dd><dt>Total time</dt><dd>${escape(formatDuration(preview.totalTimeMs))}</dd><dt>Max scroll</dt><dd>${escape(preview.maxScrollDepth)}%</dd><dt>Forwarding</dt><dd>${preview.forwardingSuspected ? 'Suspected — not confirmed' : 'No signal'}</dd><dt>Interest score</dt><dd>${escape(preview.interestScore)}/100</dd></dl></details>`
}
function quoteSelect(name: string, label: string, value: string | number, choices: readonly (string | number)[]) {
  const labels: Record<string, string> = { last_opened: 'Last opened', client_asc: 'Client A–Z', client_desc: 'Client Z–A', value_asc: 'Lowest value', value_desc: 'Highest value', interest_asc: 'Lowest interest', interest_desc: 'Highest interest', unopened_3_days: 'Unopened — 3+ days', unopened_under_3_days: 'Unopened — under 3 days', opened_once: 'Opened once', opened_multiple: 'Opened multiple times', never_opened: 'Never opened', gone_cold: 'Gone cold' }
  return `<label>${escape(label)}<select name="${escape(name)}">${choices.map(choice => `<option value="${escape(choice)}"${String(choice) === String(value) ? ' selected' : ''}>${escape(name === 'trackedIn' ? trackedPeriodLabel(choice as typeof TRACKED_PERIODS[number]) : labels[String(choice)] ?? choice)}</option>`).join('')}</select></label>`
}
function quoteOverview(screen: Extract<OpsScreen, { view: 'quote-tracker' }>, context: OpsRenderContext) {
  const { overview } = screen, period = parseTrackedIn(screen.navigation.trackedIn)
  const paging = parseOverviewPaging(quoteSearchParams(screen.navigation))
  const nav: OpsNavigation = { view: 'quote-tracker', trackedIn: period, activityPage: overview.activity.page, activitySize: paging.activity.size, attentionPage: overview.attention.page, attentionSize: paging.attention.size }
  const list = (patch: Partial<OpsNavigation> = {}): OpsNavigation => ({ view: 'quote-list', trackedIn: period, quoteOutcome: 'open', linkStatus: 'active', ...patch })
  const snapshot = overview.snapshot
  const progressTotal = overview.progress.reduce((total, bucket) => total + bucket.count, 0)
  const cards: [string, string | number, Partial<OpsNavigation>][] = [
    ['Total value', formatCurrency(snapshot.totalValue), {}], ['Active links', snapshot.activeLinks, {}], ['Hot quotes', snapshot.hotCount, { quoteStatus: 'hot' }],
    ['Warm quotes', snapshot.warmCount, { quoteStatus: 'warm' }], ['Cold quotes', snapshot.coldCount, { quoteStatus: 'cold' }],
    ['Unopened — 3+ days', snapshot.unopenedAfterThreeDays, { activity: 'unopened_3_days' }], ['Forwarded — suspected', snapshot.forwardingCount, { activity: 'forwarding' }], ['Quotes viewed', snapshot.viewedCount, { activity: 'viewed' }],
  ]
  const lists = (['attention', 'activity'] as const).map(kind => {
    const page = overview[kind], label = kind === 'attention' ? 'Needs attention' : 'Recent activity'
    const pageKey = kind === 'attention' ? 'attentionPage' : 'activityPage', sizeKey = kind === 'attention' ? 'attentionSize' : 'activitySize'
    const entries = kind === 'attention' ? overview.attention.rows.map(row => `<li>${navigation(context, { ...nav, view: 'quote-detail', quoteId: row.id, quoteFrom: 'quote-tracker' }, [row.workOrderId, row.clientName].filter(Boolean).join(' · '))}<p>${escape(row.jobAddress ?? 'Address not recorded')} · ${escape(row.reasons.join(' · '))}</p><p class="quote-last-opened">Last opened: ${escape(quoteDate(row.lastOpenedAt))}</p>${engagementPreview(row.engagementPreview)}</li>`)
      : overview.activity.rows.map(row => `<li>${navigation(context, { ...nav, view: 'quote-detail', quoteId: row.quoteId, quoteFrom: 'quote-tracker' }, [row.workOrderId, row.clientName].filter(Boolean).join(' · '))}<p>${escape(row.jobAddress ?? 'Address not recorded')} · ${escape(row.eventType)} · ${escape(quoteDate(row.createdAt))}</p>${engagementPreview(row.engagementPreview)}</li>`)
    const pageSize = pageSizeControl(context, nav, pageKey, sizeKey, page.size, `${label} page size`)
    return `<section><h2>${label}</h2>${entries.length ? `<ul class="quote-rows">${entries.join('')}</ul>` : '<p>No matching activity in this period.</p>'}${pager(context, nav, pageKey, page.page, page.pageCount, `${label} pages`, pageSize, `${page.total} ${kind === 'attention' ? 'quotes' : 'events'} · `)}</section>`
  }).join('')
  return `<h1>Quote Tracker</h1><p>As of ${escape(quoteDate(overview.asOf))}. Read-only tracked quote activity.</p><nav class="toolbar periods" aria-label="Quotes tracked in">${TRACKED_PERIODS.map(trackedIn => navigation(context, { ...nav, trackedIn, attentionPage: 1, activityPage: 1 }, trackedPeriodLabel(trackedIn), '', '', trackedIn === period)).join('')}</nav><p class="context-note">Cards and attention lists include active links, excluding won and lost quotes. Recorded opens do not confirm a sale; forwarding is suspected, not confirmed.</p><section class="metric-grid" aria-label="Tracked link snapshot">${cards.map(([label, value, patch]) => navigation(context, list(patch), `${label}: ${value}`, 'metric-button', `<span class="metric-label">${escape(label)}</span><strong class="metric-value">${escape(value)}</strong>`)).join('')}</section><section><h2>Quote progress</h2><ul class="quote-progress">${QUOTE_PROGRESS_GROUPS.map(group => { const bucket = overview.progress.find(entry => entry.id === group.id); return `<li>${navigation(context, list('activity' in group ? { activity: group.activity } : { quoteOutcome: group.id, linkStatus: 'all' }), `${group.label}: ${bucket?.count ?? 0}`, 'progress-button', `<span>${escape(group.label)}</span><strong class="progress-count">${bucket?.count ?? 0}</strong><span class="progress-track" aria-hidden="true"><span style="width:${progressTotal ? Math.min(100, Math.max(0, (bucket?.count ?? 0) / progressTotal * 100)) : 0}%"></span></span>`)}<span class="progress-meta"><strong>${escape(formatCurrency(bucket?.totalValue ?? '0'))}</strong><span>${escape(group.detail)}</span></span></li>` }).join('')}</ul></section>${navigation(context, list(), 'View tracked quotes')}<div class="quote-sections">${lists}</div><p class="context-note">Hot status may have been set manually. Each activity line is an event, not a unique viewer or a confirmed sale.</p>`
}
function quoteList(screen: Extract<OpsScreen, { view: 'quote-list' }>, context: OpsRenderContext) {
  const filters = parseQuoteListFilters(quoteSearchParams(screen.navigation)), { result } = screen
  const nav: OpsNavigation = { view: 'quote-list', trackedIn: filters.trackedIn, q: filters.search, page: filters.page, pageSize: filters.size, quoteStatus: filters.status, quoteOutcome: filters.outcome, linkStatus: filters.linkStatus, activity: filters.activity, sort: filters.sort }
  const controls = form(context, 'navigate', hidden('view', 'quote-list') + hidden('page', 1) + hidden('pageSize', filters.size), `<label>Search<input name="q" value="${escape(filters.search)}" maxlength="100"></label>${quoteSelect('trackedIn', 'Quotes tracked in', filters.trackedIn, TRACKED_PERIODS)}${quoteSelect('quoteStatus', 'Interest', filters.status, ['all', 'hot', 'warm', 'cold', 'dead'])}${quoteSelect('quoteOutcome', 'Outcome', filters.outcome, ['all', 'open', 'won', 'lost'])}${quoteSelect('linkStatus', 'Link status', filters.linkStatus, ['active', 'expired', 'all'])}${quoteSelect('activity', 'Activity', filters.activity, ['all', 'expiring', 'never_opened', 'unopened_3_days', 'unopened_under_3_days', 'opened_once', 'opened_multiple', 'viewed', 'forwarding', 'gone_cold'])}${quoteSelect('sort', 'Sort', filters.sort, ['last_opened', 'client_asc', 'client_desc', 'value_asc', 'value_desc', 'interest_asc', 'interest_desc'])}<button type="submit">Apply filters</button>`, 'toolbar filter-toolbar')
  const rows = result.rows.map(row => `<tr><td>${navigation(context, { ...nav, view: 'quote-detail', quoteId: row.id, quoteFrom: 'quote-list' }, row.clientName)}</td><td>${escape(row.companyName)}</td><td>${escape(row.jobAddress)}</td><td>${escape(formatCurrency(row.quoteValue))}</td><td>${escape(row.statusTag)} · ${escape(row.aiScore ?? 0)}/100</td><td>${escape(row.totalOpens ?? 0)}</td><td>${escape(quoteDate(row.lastOpenedAt))}</td><td>${escape(quoteDate(row.expiresAt))}</td></tr>`).join('')
  return `<h1>Tracked quotes</h1>${navigation(context, { view: 'quote-tracker', trackedIn: filters.trackedIn }, 'Back to Quote Tracker')}${controls}<p>${result.total} quotes · Total value ${escape(formatCurrency(result.kpis.totalValue))}</p>${table(['Client', 'Company', 'Address', 'Value', 'Interest', 'Opens', 'Last opened', 'Expires'], rows, 'Tracked quotes')}${rows ? '' : '<p>No matching tracked quotes.</p>'}${pager(context, nav, 'page', filters.page, result.pageCount, 'Tracked quote pages', pageSizeControl(context, nav, 'page', 'pageSize', filters.size, 'Tracked quotes page size'))}`
}
function quoteDetail(screen: Extract<OpsScreen, { view: 'quote-detail' }>, context: OpsRenderContext) {
  const { detail, navigation: nav } = screen, { quote, engagement } = detail
  const back = quoteNavigation({ ...nav, view: nav.quoteFrom ?? 'quote-list' })
  const fields: [string, unknown][] = [['Job', quote.workOrderId], ['Company', quote.companyName], ['Address', quote.jobAddress], ['Description', quote.jobDescription], ['Value', formatCurrency(quote.quoteValue)], ['Outcome', quote.outcome ?? 'Open'], ['Interest', `${quote.statusTag ?? 'Not supplied'} · ${quote.aiScore ?? 0}/100`], ['Created', quoteDate(quote.createdAt)], ['Expires', quoteDate(quote.expiresAt)], ['Internal notes', quote.internalNotes]]
  const eventRows = detail.events.slice(0, 50).map(event => `<tr><td>${escape(quoteDate(event.createdAt))}</td><td>${escape(event.eventType)}</td><td>${escape(event.deviceType)}</td><td>${escape(event.pageNumber)}</td><td>${escape(formatDuration(event.durationMs ?? 0))}</td></tr>`).join('')
  const viewerRows = detail.viewerSessions.map(viewer => `<tr><td>${escape(viewer.deviceType)}</td><td>${escape(viewer.opens)}</td><td>${escape(formatDuration(viewer.totalTimeMs))}</td><td>${escape(viewer.maxScrollDepth)}%</td><td>${escape(quoteDate(viewer.lastSeenAt))}</td></tr>`).join('')
  return `${navigation(context, back, 'Back to quotes')}<h1>${escape(quote.clientName)}</h1><p class="context-note">Read-only tracked quote details. Tracking signals do not confirm a sale.</p><div class="quote-detail-layout"><section><h2>Quote details</h2><dl class="values">${fields.map(([label, value]) => `<dt>${label}</dt><dd>${escape(supplied(value))}</dd>`).join('')}</dl></section><section>${engagement ? `<h2>Engagement</h2><dl class="values"><dt>Total opens</dt><dd>${engagement.totalOpens}</dd><dt>Unique viewers</dt><dd>${engagement.uniqueSessions}</dd><dt>Total time</dt><dd>${escape(formatDuration(engagement.totalTimeMs))}</dd><dt>Max scroll</dt><dd>${engagement.maxScrollDepth}%</dd><dt>Forwarding</dt><dd>${engagement.forwardingSuspected ? 'Suspected — not confirmed' : 'No signal'}</dd></dl>` : '<p>No engagement summary recorded.</p>'}</section></div><h2>Viewer sessions</h2>${table(['Device', 'Opens', 'Time', 'Max scroll', 'Last seen'], viewerRows, 'Quote viewer sessions')}<h2>Recent quote events</h2><p>Showing the latest ${Math.min(50, detail.events.length)} of ${detail.events.length} recorded events.</p>${table(['Time', 'Event', 'Device', 'Page', 'Duration'], eventRows, 'Quote events')}${detail.aiGuidance.aiSuggestion ? `<section><h2>Saved guidance — unreviewed</h2><p class="source-text">${escape(detail.aiGuidance.aiSuggestion.recommendedMove)}</p></section>` : ''}`
}

function getQuoteLink(screen: Extract<OpsScreen, { view: 'get-quote-link' }>, context: OpsRenderContext) {
  const { state, message } = screen
  const heading = `<h1>Get quote link</h1>${state.jobNumber ? `<p>ServiceM8 job ${escape(state.jobNumber)}</p>` : ''}${message ? `<p role="status">${escape(message)}</p>` : ''}`
  if (state.kind === 'live') {
    return heading + (state.warning ? `<p role="status">${escape(state.warning)}</p>` : '') + `<section><label for="tracked-link">Tracked quote link</label><input id="tracked-link" type="url" readonly value="${escape(state.link)}"><p>${state.expiresAt ? `Expires ${escape(quoteDate(state.expiresAt))}.` : 'This link has no expiry date.'}</p><button type="button" data-copy-quote-link>Copy link</button></section>`
  }
  if (state.kind === 'blocked') return heading + `<p role="status">${escape(state.message)}</p>`
  if (state.kind === 'reactivation') {
    return heading + `<p>This tracked link has expired or been archived. Reactivating it may make previously shared copies of the same URL work again.</p>${form(context, 'reactivate-quote-link', '', '<button type="submit">Reactivate tracked link</button>')}`
  }
  if (screen.proposalPilot) {
    return heading + `<p>Create the protected R260208 proposal review link. Internal use only.</p>${form(context, 'create-quote-link', '', '<button type="submit">Generate quote and create link</button>')}`
  }
  if (screen.generationAllowed) {
    return heading + `<p>RGTools uses the job diary’s quote PDF when available. Otherwise it generates a PDF from saved billing items using the default ServiceM8 quote template.</p>${form(context, 'create-quote-link', '', '<button type="submit">Generate quote and create link</button>')}`
  }
  return heading + `<p>Use the quote PDF from this ServiceM8 job to create a tracked link.</p>${form(context, 'create-quote-link', '', '<button type="submit">Create tracked link</button>')}`
}

export function renderOpsScreen(screen: OpsScreen, context: OpsRenderContext): string {
  let action: URL
  try { action = new URL(context.actionUrl) } catch { throw new Error('Ops Dashboard requires its fixed absolute form endpoint.') }
  if (!['https://www.rgtools.co.nz', 'https://rgtools-git-dev-royalglass-debugs-projects.vercel.app'].includes(action.origin)
    || action.pathname !== '/api/ops-dashboard/view' || action.username || action.password || action.search || action.hash || /[\s\\]/.test(context.actionUrl)) throw new Error('Unapproved Ops Dashboard form endpoint.')
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(context.scriptNonce)) throw new Error('A bounded script nonce is required.')
  const title = screen.view === 'home' ? 'RGTools' : screen.view === 'error' ? screen.title : screen.view === 'work-orders' ? 'Work Orders' : screen.view === 'get-quote-link' ? 'Get quote link' : screen.view.startsWith('quote-') ? 'Quote Tracker' : 'Loss Review'
  const body = screen.view === 'home' ? `<ul class="dashboard-list">${OPS_DASHBOARDS.filter(entry => entry.id === 'work-orders' || (entry.id === 'loss-review' ? context.canReviewLosses : context.canTrackQuotes)).map(entry => `<li>${navigation(context, { view: entry.id }, entry.title)}<p>${escape(entry.description)}</p></li>`).join('')}</ul>`
    : screen.view === 'quote-tracker' ? quoteOverview(screen, context) : screen.view === 'quote-list' ? quoteList(screen, context) : screen.view === 'quote-detail' ? quoteDetail(screen, context) : screen.view === 'get-quote-link' ? getQuoteLink(screen, context)
    : screen.view === 'work-orders' ? workOrders(screen, context) : screen.view === 'loss-review' ? lossQueue(screen, context) : screen.view === 'loss-detail' ? lossDetail(screen, context) : `<h1>${escape(screen.title)}</h1><p role="alert">${escape(screen.message)}</p>`
  const current: OpsNavigation | null = screen.view === 'work-orders' || screen.view === 'loss-review' ? screen.navigation : screen.view === 'loss-detail' ? { view: 'loss-detail', jobUuid: screen.row.jobUuid, returnTo: screen.returnTo } : null
  const publicationVersion = 'publicationVersion' in screen ? screen.publicationVersion : null
  const sourceVersion = publicationVersion ?? (screen.view === 'work-orders' ? screen.latest?.publication.publicationId : screen.view === 'loss-review' ? screen.source?.publicationId : null) ?? ''
  const transport = current ? form(context, 'version', hidden('view', current.view === 'work-orders' ? 'work-orders' : 'loss-review'), '', '', ' hidden data-ops-version')
    + form(context, 'navigate', navigationFields(current), '', '', ' hidden data-ops-reload') : ''
  const bootstrap = context.quoteLinkBootstrap ? form(context, 'show-quote-link', '', '', '', ' hidden data-ops-bootstrap')
    : context.launchNavigation ? form(context, 'navigate', navigationFields(context.launchNavigation), '', '', ' hidden data-ops-bootstrap') : ''
  const footer = screen.view === 'home' || screen.view === 'get-quote-link' ? ''
    : `<footer class="dashboard-footer"><nav aria-label="RGTools navigation">${navigation(context, { view: 'home' }, 'Home — RGTools')}</nav></footer>`
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escape(title)}${title === 'RGTools' ? '' : ' · RGTools'}</title><link rel="stylesheet" href="https://platform.servicem8.com/sdk/1.0/sdk.css"><style>${OPS_STYLES}</style></head><body data-ops-view="${escape(screen.view)}" data-source-version="${escape(sourceVersion)}" data-session-expires-at="${escape(context.sessionExpiresAt)}"><p data-ops-status role="status" aria-live="polite"></p><main>${body}</main>${footer}${transport}${bootstrap}<script nonce="${escape(context.scriptNonce)}">${OPS_CLIENT_SCRIPT}</script></body></html>`
}
