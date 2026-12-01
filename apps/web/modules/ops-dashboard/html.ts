import { randomUUID } from 'node:crypto'
import { filterPublishedOutput, TABLE_A_SOURCE_HEADERS, TABLE_B_SOURCE_HEADERS } from '@/modules/kanban/published-output'
import { filterPublishedGroups, groupPublishedProducts } from '@/modules/kanban/grouped-published-output'
import { BOARD6_COLUMNS } from '@/modules/loss-review/board6'
import { CATEGORIES, EVIDENCE_BASES, OUTCOMES, UUID, canConfirm, canKeepUnknown, currentReviewValues, hasLegacyEntry,
  type DecisionAction, type LossReviewCase, type LossReviewValues, type SaveDecisionInput } from '@/modules/loss-review/domain'
import { OPS_DASHBOARDS, type OpsNavigation, type OpsRenderContext, type OpsScreen } from './contracts'

const escape = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
const hidden = (name: string, value: unknown) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`
const actionLabels: Record<DecisionAction, string> = { confirm: 'Confirm', correct: 'Correct', keep_unknown: 'Keep Unknown' }
const valueLabels: [keyof LossReviewValues, string][] = [['outcome', 'Outcome'], ['clientReason', 'Client reason'], ['internalReason', 'Internal decline reason'],
  ['explanation', 'Short explanation'], ['evidenceBasis', 'Evidence basis'], ['sourceAndDate', 'Source and evidence date'], ['reviewerAndDate', 'Reviewer and date'], ['nextCheck', 'Next check']]
const supplied = (value: unknown) => value === null || value === undefined || value === '' ? 'Not supplied' : typeof value === 'object' ? JSON.stringify(value) : String(value)

function form(context: OpsRenderContext, command: string, fields: string, body: string, className = '') {
  return `<form method="post" action="${escape(context.actionUrl)}" class="${escape(className)}">${hidden('session', context.session)}${hidden('command', command)}${fields}${body}</form>`
}
function navigation(context: OpsRenderContext, target: OpsNavigation, label: string) {
  return form(context, 'navigate', Object.entries(target).map(([key, value]) => hidden(key, value)).join(''), `<button type="submit" class="btn btn-default">${escape(label)}</button>`, 'navigation-form')
}
function jobLink(uuid: string) {
  return UUID.test(uuid) ? `<a href="https://go.servicem8.com/OpenJob/${escape(uuid.toLowerCase())}" target="_blank" rel="noopener noreferrer">Open job in ServiceM8</a>` : ''
}
function valuesTable(values: LossReviewValues | Record<string, unknown>) {
  return `<dl class="values">${valueLabels.map(([key, label]) => `<dt>${label}</dt><dd>${escape(supplied(values[key]))}</dd>`).join('')}</dl>`
}
function sourceInfo(source: { sourceAsOf: string; generatedAt: string | null; receivedAt: string; coverage?: string; boardDate?: string }) {
  return `<section aria-label="Source freshness"><p>Source cutoff: ${escape(source.sourceAsOf)}<br>Generated: ${escape(supplied(source.generatedAt))}<br>Received: ${escape(source.receivedAt)}</p>${source.boardDate ? `<p>Board date: ${escape(source.boardDate)}</p>` : ''}${source.coverage ? `<p>Coverage: ${escape(source.coverage)}</p>` : ''}</section>`
}
function pageState(nav: OpsNavigation, count: number, itemCount = 0) {
  const size = [25, 50, 100].includes(nav.pageSize ?? 25) ? nav.pageSize ?? 25 : 25
  const pages = Math.max(1, Math.ceil(count / size)), itemPages = Math.max(1, Math.ceil(itemCount / size))
  return { size, pages, itemPages, page: Math.min(Math.max(1, Math.trunc(nav.page ?? 1)), pages), itemsPage: Math.min(Math.max(1, Math.trunc(nav.itemsPage ?? 1)), itemPages) }
}
function controls(context: OpsRenderContext, nav: OpsNavigation, size: number) {
  return form(context, 'navigate', hidden('view', nav.view) + hidden('page', 1) + (nav.view === 'work-orders' ? hidden('itemsPage', 1) : ''),
    `<label>Search<input type="search" name="q" maxlength="100" value="${escape(nav.q ?? '')}"></label><label>Page size<select name="pageSize">${[25, 50, 100].map(value => `<option value="${value}"${size === value ? ' selected' : ''}>${value}</option>`).join('')}</select></label><button type="submit" class="btn btn-default">Apply</button>`, 'toolbar')
}
function pager(context: OpsRenderContext, nav: OpsNavigation, key: 'page' | 'itemsPage', current: number, total: number, label: string) {
  return `<nav class="toolbar" aria-label="${escape(label)}">${current > 1 ? navigation(context, { ...nav, [key]: current - 1 }, 'Previous') : '<span>Previous</span>'}<span>Page ${current} of ${total}</span>${current < total ? navigation(context, { ...nav, [key]: current + 1 }, 'Next') : '<span>Next</span>'}</nav>`
}
function table(headers: readonly string[], rows: string, label: string) {
  return `<div class="table-scroll"><table aria-label="${escape(label)}"><thead><tr>${headers.map(header => `<th scope="col">${escape(header)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`
}
function workOrders(screen: Extract<OpsScreen, { view: 'work-orders' }>, context: OpsRenderContext) {
  if (!screen.latest) return '<h1>Work Orders</h1><p>No Kanban publication received yet.</p>'
  const { publication, receivedAt } = screen.latest
  const source = { jobs: publication.tables.jobs.map(row => ({ key: row.id, cells: row.cells })), products: publication.tables.products.map(row => ({ key: row.id, cells: row.cells })) }
  const q = screen.navigation.q ?? '', jobs = filterPublishedOutput(source, q).jobs, groups = filterPublishedGroups(groupPublishedProducts(source), q)
  const state = pageState(screen.navigation, jobs.length, groups.length)
  const nav: OpsNavigation = { view: 'work-orders', q, page: state.page, itemsPage: state.itemsPage, pageSize: state.size }
  const jobRows = jobs.slice((state.page - 1) * state.size, state.page * state.size).map(row => `<tr>${row.cells.map((cell, index) => `<td><span class="source-text">${escape(cell)}</span>${index === 0 ? jobLink(row.key) : ''}</td>`).join('')}</tr>`).join('')
  const productRows = groups.slice((state.itemsPage - 1) * state.size, state.itemsPage * state.size).map(row => `<tr>${row.cells.map((cell, index) => `<td>${index === 1 ? row.materials.map(item => `<details><summary>${escape(item.description ? item.label : '')}</summary><div class="source-text">${escape(item.description)}</div></details>`).join('') + `<details><summary>Published materials source</summary><div class="source-text">${escape(cell)}</div></details>` : `<span class="source-text">${escape(cell)}</span>`}</td>`).join('')}</tr>`).join('')
  return `<h1>Work Orders</h1>${sourceInfo({ sourceAsOf: publication.sourceAsOf, generatedAt: publication.generatedAt, receivedAt })}<p>Stored Kanban publication: ${escape(publication.publicationId)}. These source fields are read-only.</p>${controls(context, nav, state.size)}
    <section><h2>Table A — Every work order</h2>${table(TABLE_A_SOURCE_HEADERS, jobRows, 'Every work order')}${!jobs.length ? '<p>No matching work orders.</p>' : ''}${pager(context, nav, 'page', state.page, state.pages, 'Work Order pages')}</section>
    <section><h2>Table B — Due within 3 weeks</h2>${table(TABLE_B_SOURCE_HEADERS, productRows, 'Due work order products')}${!groups.length ? '<p>No matching product rows.</p>' : ''}${pager(context, nav, 'itemsPage', state.itemsPage, state.itemPages, 'Product pages')}</section>
    <p>Use Home or Apply to load the latest stored publication. Existing Kanban updates and staff inputs remain owned by their current workflow.</p>`
}
function reasonSummary(row: LossReviewCase) {
  return `<details><summary>Review context</summary><p><strong>Unreviewed suggestion:</strong> ${escape(row.suggestion?.clientReason ?? 'No supported suggestion')}</p><p><strong>Confirmed human reason:</strong> ${escape(row.decision ? row.decision.values.clientReason : 'No confirmed decision')}</p>${hasLegacyEntry(row.legacy) ? `<p><strong>Existing staff entry:</strong> ${escape(supplied(row.legacy.clientReason))}</p>` : ''}<p>${escape(row.reviewState)}</p>${row.needsRereview ? '<p>New evidence needs review. Existing decision retained.</p>' : ''}</details>`
}
function lossQueue(screen: Extract<OpsScreen, { view: 'loss-review' }>, context: OpsRenderContext) {
  const q = (screen.navigation.q ?? '').trim().toLocaleLowerCase('en-NZ')
  const rows = screen.cases.filter(row => !q || [row.jobNumber, row.customer, row.site, ...row.board6?.cells ?? [], row.decision?.values.clientReason, row.suggestion?.clientReason].some(value => value?.toLocaleLowerCase('en-NZ').includes(q)))
  const state = pageState(screen.navigation, rows.length), nav: OpsNavigation = { view: 'loss-review', q: screen.navigation.q ?? '', page: state.page, pageSize: state.size }
  const sourceRows = rows.slice((state.page - 1) * state.size, state.page * state.size).map(row => {
    const review = navigation(context, { view: 'loss-detail', jobUuid: row.jobUuid }, 'Review loss')
    if (!row.board6) return `<tr><td colspan="10"><p>${escape([row.jobNumber, row.customer, row.site].filter(Boolean).join(' · '))}</p><p>No Board 6 row supplied. Review history retained.</p>${reasonSummary(row)}${review}</td></tr>`
    return `<tr>${row.board6.cells.map((cell, index) => `<td><span class="source-text">${escape(cell)}</span>${index === 8 ? reasonSummary(row) : ''}${index === 9 ? `${row.inLatestPublication === false ? '<p>Outside latest publication — history retained.</p>' : ''}${review}` : ''}</td>`).join('')}</tr>`
  }).join('')
  return `<h1>Loss Review</h1>${screen.source ? sourceInfo(screen.source) : '<p>No accepted Kanban Board 6 publication is recorded.</p>'}<p>Reminders on hold. Source evidence and human decisions are separate.</p>${controls(context, nav, state.size)}${table(BOARD6_COLUMNS, sourceRows, 'Board 6 loss review queue')}${!rows.length ? '<p>No matching review cases.</p>' : ''}${pager(context, nav, 'page', state.page, state.pages, 'Loss review pages')}`
}
function draftFor(row: LossReviewCase, action: DecisionAction): SaveDecisionInput {
  const current = currentReviewValues(row), protectedEntry = row.decision || hasLegacyEntry(row.legacy)
  let values = current
  if (action === 'confirm' || action === 'correct' && !protectedEntry) values = row.suggestion ?? current
  if (action === 'keep_unknown') {
    const supported = current.outcome === 'Unknown' && ['No response', 'On hold'].includes(row.suggestion?.outcome ?? '') ? row.suggestion! : current
    values = { ...supported, clientReason: 'Unknown', internalReason: '' }
  }
  return { jobUuid: row.jobUuid, expectedRevision: row.revision, expectedSnapshotId: row.snapshotId, requestId: randomUUID(), action,
    values: { ...values, reviewerAndDate: '' }, evidenceIds: row.evidence.map(source => source.sourceId), explanation: '', acknowledgedEvidence: false }
}
function select(name: string, label: string, choices: readonly string[], value: string) {
  return `<label>${escape(label)}<select name="${escape(name)}">${[...new Set([...choices, value])].map(choice => `<option value="${escape(choice)}"${choice === value ? ' selected' : ''}>${escape(choice)}</option>`).join('')}</select></label>`
}
function reviewForm(row: LossReviewCase, draft: SaveDecisionInput, context: OpsRenderContext) {
  const { action, values } = draft
  const base = ['jobUuid', 'expectedRevision', 'expectedSnapshotId', 'requestId', 'action'].map(key => hidden(key, draft[key as keyof SaveDecisionInput])).join('')
  const editable = action === 'correct'
  const fields = editable ? select('outcome', 'Outcome', OUTCOMES, values.outcome) + select('clientReason', 'Client reason', [...CATEGORIES, 'Unknown', 'Not applicable'], values.clientReason)
    + `<label>Internal decline reason<input name="internalReason" maxlength="8000" value="${escape(values.internalReason)}"></label>` + select('evidenceBasis', 'Evidence basis', EVIDENCE_BASES, values.evidenceBasis)
    + `<label>Short explanation<textarea name="explanation" maxlength="8000" required>${escape(values.explanation)}</textarea></label><label>Source and evidence date<input name="sourceAndDate" maxlength="8000" value="${escape(values.sourceAndDate)}"></label>`
    : ['outcome', 'clientReason', 'internalReason', 'evidenceBasis', 'explanation', 'sourceAndDate'].map(key => hidden(key, values[key as keyof LossReviewValues])).join('') + valuesTable(values)
  const nextCheck = editable || ['No response', 'On hold'].includes(values.outcome) ? `<label>Next check<input type="date" name="nextCheck" value="${escape(values.nextCheck ?? '')}"${['No response', 'On hold'].includes(values.outcome) ? ' required' : ''}></label><p>Review date only; no reminder is scheduled.</p>` : hidden('nextCheck', values.nextCheck ?? '')
  const evidence = row.evidence.length ? `<fieldset><legend>Evidence reviewed</legend>${row.evidence.map(source => `<label class="check"><input type="checkbox" name="evidenceId" value="${escape(source.sourceId)}"${draft.evidenceIds.includes(source.sourceId) ? ' checked' : ''}>${escape(source.sourceId)} · ${escape(source.evidenceDate ?? 'Date unavailable')}</label>`).join('')}</fieldset>` : '<p>No structured evidence was supplied.</p>'
  const explanation = action === 'confirm' ? hidden('decisionExplanation', draft.explanation) : `<label>${action === 'keep_unknown' ? 'Why keep Unknown' : 'Correction explanation'}<textarea name="decisionExplanation" maxlength="8000"${action === 'keep_unknown' || row.decision || hasLegacyEntry(row.legacy) || row.legacyConflict ? ' required' : ''}>${escape(draft.explanation)}</textarea></label>`
  return form(context, 'preview', base, `<fieldset><legend>${actionLabels[action]}</legend>${action === 'correct' ? '<p>Explain any change to a known staff decision. Both original and incoming entries remain in history.</p>' : ''}${fields}${nextCheck}${evidence}${explanation}<label class="check"><input type="checkbox" name="acknowledgedEvidence"${draft.acknowledgedEvidence ? ' checked' : ''}${values.outcome !== 'Unknown' && !editable ? ' required' : ''}>I checked the source attribution, context and interpretation.</label><p>Preview before saving. Reviewer: ${escape(context.reviewerName)}.</p><button type="submit" class="btn btn-primary">${actionLabels[action]}</button></fieldset>`, 'review-form')
}
function lossDetail(screen: Extract<OpsScreen, { view: 'loss-detail' }>, context: OpsRenderContext) {
  const { row } = screen
  const back = navigation(context, { view: 'loss-review' }, 'Back to Loss Review')
  const evidence = `<section><h2>Evidence</h2>${row.evidence.length ? row.evidence.map(source => `<article><h3>${escape(source.sourceId)}</h3><p>${source.synthetic ? 'Synthetic example · ' : ''}Evidence date: ${escape(source.evidenceDate ?? 'Not supplied')} · Basis: ${escape(source.basis)}</p><p>Source reference: ${escape(supplied(source.sourceReference))}</p><p class="source-text">${escape(source.text?.trim() ? source.text : 'Original source body unavailable.')}</p></article>`).join('') : '<p>No source bodies were supplied. Keep Unknown when the reason cannot be established.</p>'}</section>`
  let editor: string
  if (screen.preview) {
    const { preview } = screen
    editor = `<section><h2>Preview ${actionLabels[preview.input.action]}</h2><div class="comparison"><section><h3>Before — saved staff values</h3>${valuesTable(currentReviewValues(row))}</section><section><h3>After — proposed values</h3>${valuesTable(preview.values)}</section></div><p>${escape(preview.reviewState)}</p>${preview.input.explanation ? `<p>Review explanation: ${escape(preview.input.explanation)}</p>` : ''}<p>Save records this exact reviewed preview. It does not change ServiceM8 or release reminders.</p>${form(context, 'save', hidden('previewToken', preview.token), '<button type="submit" class="btn btn-primary">Save decision</button>')}<details><summary>Edit retained draft</summary>${reviewForm(row, preview.input, context)}</details>${navigation(context, { view: 'loss-detail', jobUuid: row.jobUuid }, 'Cancel preview and discard draft')}</section>`
  } else if (screen.draft) {
    const changed = screen.draft.expectedRevision !== row.revision || screen.draft.expectedSnapshotId !== row.snapshotId
    editor = `<section><h2>Retained review draft</h2>${changed ? '<p role="alert">The saved review or source changed. Your original draft is retained; cancel and reopen the current review to reconcile before saving.</p>' : ''}${reviewForm(row, screen.draft, context)}${navigation(context, { view: 'loss-detail', jobUuid: row.jobUuid }, 'Cancel and discard draft')}</section>`
  } else {
    editor = `<section><h2>Human review</h2><p>Choose an action, review the fields and preview before saving.</p>${(['confirm', 'correct', 'keep_unknown'] as const).map(action => {
      const allowed = action === 'confirm' ? canConfirm(row) : action === 'keep_unknown' ? canKeepUnknown(row) : true
      return allowed ? `<details><summary>${actionLabels[action]}</summary>${reviewForm(row, draftFor(row, action), context)}</details>` : `<p><button type="button" disabled>${actionLabels[action]}</button> ${action === 'confirm' ? 'Requires a supported suggestion and available evidence; use Correct for an existing staff difference.' : 'Cannot clear an existing staff reason; use Correct.'}</p>`
    }).join('')}</section>`
  }
  const history = `<section><h2>Decision history</h2>${row.history.length ? row.history.slice().reverse().map(decision => `<details><summary>Revision ${decision.revision} · ${escape(decision.reviewerName)} · ${escape(decision.reviewedAt)}</summary><p>Action: ${escape(decision.action)} · Snapshot: ${escape(decision.snapshotId)}</p>${valuesTable(decision.values)}<p>Review explanation: ${escape(supplied(decision.explanation))}</p><p>Evidence: ${escape(decision.evidenceIds.join('; '))}</p></details>`).join('') : '<p>No human decision revisions recorded.</p>'}</section>`
  return `${back}<h1>Loss Review · ${escape(row.jobNumber)}</h1><p>${escape([row.customer, row.site].filter(Boolean).join(' · '))}</p>${jobLink(row.jobUuid)}${screen.error ? `<p role="alert">${escape(screen.error)}</p>` : ''}${screen.notice ? `<p role="status">${escape(screen.notice)}</p>` : ''}${sourceInfo({ sourceAsOf: row.sourceAsOf, generatedAt: row.generatedAt, receivedAt: row.publicationReceivedAt ?? row.importedAt, coverage: row.coverage, boardDate: row.board6?.sourceAsOf })}<p>Snapshot: ${escape(row.snapshotId)} · Reminders on hold.</p>${row.inLatestPublication === false ? '<p>Outside latest Kanban publication — history retained.</p>' : ''}${row.needsRereview ? '<p role="status">New evidence needs review. Existing staff decision retained.</p>' : ''}
    ${row.board6 ? `<section><h2>Original Board 6 source row</h2>${table(BOARD6_COLUMNS, `<tr>${row.board6.cells.map(cell => `<td class="source-text">${escape(cell)}</td>`).join('')}</tr>`, 'Original Board 6 source row')}</section>` : ''}
    ${row.legacyConflict ? `<section><h2>Staff entry reconciliation</h2><p>The incoming staff entry differs. Use Correct after comparing both entries.</p><div class="comparison"><section><h3>Original staff entry</h3>${valuesTable(row.legacy)}</section><section><h3>Incoming staff entry</h3>${valuesTable(row.incomingLegacy)}</section></div></section>` : ''}
    <div class="comparison"><section><h2>Confirmed human decision</h2>${row.decision ? `<p>${escape(row.reviewState)} · ${escape(row.decision.reviewerName)} · ${escape(row.decision.reviewedAt)}</p>${valuesTable(row.decision.values)}` : `<p>No confirmed decision.${hasLegacyEntry(row.legacy) ? ' Existing staff entry — verification pending.' : ''}</p>${hasLegacyEntry(row.legacy) ? valuesTable(row.legacy) : ''}`}</section><section><h2>Unreviewed suggestion</h2>${row.suggestion ? valuesTable({ ...row.suggestion, reviewerAndDate: '' }) : '<p>No supported suggestion. The reason remains Unknown.</p>'}${row.uncertainty.length ? `<ul>${row.uncertainty.map(value => `<li>${escape(value)}</li>`).join('')}</ul>` : ''}</section></div>${evidence}${editor}${history}`
}

/** Standalone native HTML; no script, iframe, browser storage or capability URL. */
export function renderOpsScreen(screen: OpsScreen, context: OpsRenderContext): string {
  let action: URL
  try { action = new URL(context.actionUrl) } catch { throw new Error('Ops Dashboard requires its fixed absolute form endpoint.') }
  if (!['https://www.rgtools.co.nz', 'https://rgtools-git-dev-royalglass-debugs-projects.vercel.app'].includes(action.origin)
    || action.pathname !== '/api/ops-dashboard/view' || action.username || action.password || action.search || action.hash || /[\s\\]/.test(context.actionUrl)) throw new Error('Unapproved Ops Dashboard form endpoint.')
  const title = screen.view === 'home' ? 'Ops Dashboard' : screen.view === 'error' ? screen.title : screen.view === 'work-orders' ? 'Work Orders' : 'Loss Review'
  const body = screen.view === 'home' ? `<h1>Ops Dashboard</h1><ul class="dashboard-list">${OPS_DASHBOARDS.map(entry => `<li>${navigation(context, { view: entry.id }, entry.title)}<p>${escape(entry.description)}</p></li>`).join('')}</ul>`
    : screen.view === 'work-orders' ? workOrders(screen, context) : screen.view === 'loss-review' ? lossQueue(screen, context) : screen.view === 'loss-detail' ? lossDetail(screen, context) : `<h1>${escape(screen.title)}</h1><p role="alert">${escape(screen.message)}</p>`
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escape(title)} · Ops Dashboard</title><link rel="stylesheet" href="https://platform.servicem8.com/sdk/1.0/sdk.css"><style>body{font-family:Arial,sans-serif;margin:0;padding:16px;color:#252525;background:#fff;font-size:14px;line-height:1.45}h1{font-size:22px}h2{font-size:18px}h3{font-size:15px}section{margin:20px 0}button,input,select,textarea{font:inherit}button{cursor:pointer}button:disabled{cursor:default}a{display:inline-block;margin:4px 0}form{margin:8px 0}label{display:block;margin:10px 0}input:not([type=checkbox]):not([type=hidden]),select,textarea{display:block;max-width:100%;box-sizing:border-box;padding:6px}textarea{width:100%;min-height:80px}fieldset{border:1px solid #d6d6d6;padding:12px;margin:12px 0}legend{font-weight:bold}details{margin:8px 0}summary{cursor:pointer}nav.toolbar,.toolbar,.comparison{display:flex;flex-wrap:wrap;gap:12px;align-items:center}.navigation-form{display:inline-block}.comparison{align-items:flex-start}.comparison>section{flex:1;min-width:260px}.table-scroll{overflow-x:auto}table{width:100%;border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left;vertical-align:top}th{background:#f5f5f5}.source-text,dd{white-space:pre-wrap;overflow-wrap:anywhere}.source-text{display:block}.values{display:grid;grid-template-columns:minmax(110px,1fr) minmax(0,2fr);gap:6px 12px}.values dt{font-weight:bold}.values dd{margin:0}.check input{margin-right:8px}.dashboard-list{padding-left:20px}.dashboard-list li{margin:18px 0}[role=alert]{color:#8b1e1e}.review-form{max-width:780px}</style></head><body><header><nav aria-label="Ops Dashboard navigation">${screen.view === 'home' ? '<span>Ops Dashboard</span>' : navigation(context, { view: 'home' }, 'Home — Ops Dashboard')}</nav></header><main>${body}</main></body></html>`
}
