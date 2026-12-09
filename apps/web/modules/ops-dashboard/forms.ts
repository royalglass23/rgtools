import { EVIDENCE_BASES, OUTCOMES, UUID, validEvidenceDate, type DecisionAction, type EvidenceBasis, type LossOutcome } from '@/modules/loss-review/domain'
import { OPS_REVIEW_OUTCOMES, OPS_REVIEW_STATES, type OpsLossNavigation, type OpsNavigation, type OpsSubmission } from './contracts'
import { DASHBOARD_PAGE_SIZES } from '@/modules/kanban/work-orders'
import { TRACKED_PERIODS } from '@/modules/quote-tracker/quote-period'
import { parseQuoteListFilters } from '@/modules/quote-tracker/list-filters'

const RETURN_FIELDS = ['returnQ', 'returnPage', 'returnPageSize', 'returnReviewState', 'returnOutcome', 'returnInline']

/** Native form transport only. Authentication and domain validation remain server-side. */
export function parseOpsSubmission(form: FormData): OpsSubmission {
  const fields = new Map<string, string[]>()
  for (const [key, value] of form.entries()) {
    if (typeof value !== 'string' || key.length > 64) throw new Error('Invalid form field.')
    const values = fields.get(key) ?? []
    values.push(value)
    if (values.length > (key === 'evidenceId' ? 500 : 1)) throw new Error('Duplicate form field.')
    fields.set(key, values)
    if (fields.size > 32) throw new Error('Too many form fields.')
  }
  function text(key: string, max: number, required = true): string {
    const value = fields.get(key)?.[0]
    if (value === undefined) { if (required) throw new Error('Missing form field.'); return '' }
    if (value.length > max || required && !value.trim() || /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) throw new Error('Invalid form text.')
    return value
  }
  function exact(keys: string[]) {
    if ([...fields.keys()].some(key => !['session', 'command', ...keys].includes(key))) throw new Error('Unsupported form field.')
  }
  function uuid(key: string) {
    const value = text(key, 36)
    if (!UUID.test(value)) throw new Error('Invalid job or request identity.')
    return value.toLowerCase()
  }
  function integer(key: string, minimum: number, maximum: number): number {
    const value = text(key, 16)
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < minimum || Number(value) > maximum) throw new Error('Invalid form number.')
    return Number(value)
  }
  function pageSize(key: string) {
    const size = integer(key, 5, 50)
    if (!DASHBOARD_PAGE_SIZES.some(value => value === size)) throw new Error('Unsupported page size.')
    return size
  }
  function choice(key: string, choices: readonly string[]) {
    const value = text(key, 64, false)
    if (value && !choices.includes(value)) throw new Error('Unsupported review filter.')
    return value
  }
  function returnNavigation(): OpsLossNavigation | undefined {
    if (!RETURN_FIELDS.some(key => fields.has(key))) return undefined
    return {
      view: 'loss-review',
      ...(choice('returnInline', ['true']) === 'true' ? { inline: true as const } : {}),
      ...(fields.has('returnQ') ? { q: text('returnQ', 100, false) } : {}),
      ...(fields.has('returnPage') ? { page: integer('returnPage', 1, 10000) } : {}),
      ...(fields.has('returnPageSize') ? { pageSize: pageSize('returnPageSize') } : {}),
      ...(fields.has('returnReviewState') ? { reviewState: choice('returnReviewState', OPS_REVIEW_STATES) } : {}),
      ...(fields.has('returnOutcome') ? { outcome: choice('returnOutcome', OPS_REVIEW_OUTCOMES) } : {}),
    }
  }
  const session = text('session', 4096), command = text('command', 32)
  if (command === 'show-quote-link' || command === 'create-quote-link' || command === 'reactivate-quote-link') {
    exact([])
    return { session, command: { kind: command } }
  }
  if (command === 'version') {
    exact(['view'])
    const view = text('view', 20)
    if (view !== 'work-orders' && view !== 'loss-review') throw new Error('Unknown publication view.')
    return { session, command: { kind: 'version', view } }
  }
  if (command === 'refresh-work-orders') {
    exact([])
    return { session, command: { kind: 'refresh-work-orders' } }
  }
  if (command === 'save') {
    exact(['previewToken', ...RETURN_FIELDS])
    const returnTo = returnNavigation()
    return { session, command: { kind: 'save', previewToken: text('previewToken', 1024 * 1024) }, ...(returnTo ? { returnTo } : {}) }
  }
  if (command === 'navigate') {
    const view = text('view', 20)
    if (['quote-tracker', 'quote-list', 'quote-detail'].includes(view)) {
      const overviewFields = ['trackedIn', 'attentionPage', 'attentionSize', 'activityPage', 'activitySize']
      const listFields = ['q', 'page', 'pageSize', 'quoteStatus', 'quoteOutcome', 'linkStatus', 'activity', 'sort']
      exact(['view', ...overviewFields, ...(view === 'quote-tracker' ? [] : listFields), ...(view === 'quote-detail' ? ['quoteId', 'quoteFrom'] : [])])
      const navigation: OpsNavigation = { view: view as OpsNavigation['view'] }
      if (fields.has('trackedIn')) {
        const trackedIn = text('trackedIn', 8)
        if (!TRACKED_PERIODS.includes(trackedIn as typeof TRACKED_PERIODS[number])) throw new Error('Unsupported quote period.')
        navigation.trackedIn = trackedIn as typeof TRACKED_PERIODS[number]
      }
      for (const key of ['attentionPage', 'activityPage', 'page'] as const) if (fields.has(key)) navigation[key] = integer(key, 1, 10000)
      for (const key of ['attentionSize', 'activitySize', 'pageSize'] as const) if (fields.has(key)) navigation[key] = pageSize(key)
      if (fields.has('q')) navigation.q = text('q', 100, false)
      const filterKeys = { quoteStatus: 'status', quoteOutcome: 'outcome', linkStatus: 'linkStatus', activity: 'activity', sort: 'sort' } as const
      for (const key of Object.keys(filterKeys) as (keyof typeof filterKeys)[]) {
        if (!fields.has(key)) continue
        const value = text(key, 64)
        const parsed = parseQuoteListFilters({ [filterKeys[key]]: value })
        if (parsed[filterKeys[key]] !== value) throw new Error('Unsupported quote filter.')
        navigation[key] = value
      }
      if (view === 'quote-detail') {
        navigation.quoteId = uuid('quoteId')
        if (fields.has('quoteFrom')) {
          const from = text('quoteFrom', 20)
          if (from !== 'quote-tracker' && from !== 'quote-list') throw new Error('Unsupported quote return view.')
          navigation.quoteFrom = from
        }
      }
      return { session, command: { kind: 'navigate', navigation } }
    }
    if (!['home', 'work-orders', 'loss-review', 'loss-detail'].includes(view)) throw new Error('Unknown dashboard.')
    exact(view === 'home' ? ['view'] : view === 'loss-detail' ? ['view', 'jobUuid', ...RETURN_FIELDS]
      : ['view', 'q', 'page', 'pageSize', ...(view === 'work-orders' ? ['itemsPage', 'itemsPageSize', 'historyPage', 'publication', 'changePage'] : ['reviewState', 'outcome'])])
    const navigation: OpsNavigation = { view: view as OpsNavigation['view'] }
    if (view === 'loss-detail') {
      navigation.jobUuid = uuid('jobUuid')
      const returnTo = returnNavigation()
      if (returnTo) navigation.returnTo = returnTo
    }
    if (fields.has('q')) navigation.q = text('q', 100, false)
    if (fields.has('page')) navigation.page = integer('page', 1, 10000)
    if (fields.has('itemsPage')) navigation.itemsPage = integer('itemsPage', 1, 10000)
    if (fields.has('pageSize')) navigation.pageSize = pageSize('pageSize')
    if (fields.has('itemsPageSize')) navigation.itemsPageSize = pageSize('itemsPageSize')
    if (fields.has('historyPage')) navigation.historyPage = integer('historyPage', 1, 1000)
    if (fields.has('changePage')) navigation.changePage = integer('changePage', 1, 10000)
    if (fields.has('publication')) {
      const value = text('publication', 36, false)
      if (value) { if (!UUID.test(value)) throw new Error('Invalid publication identity.'); navigation.publication = value.toLowerCase() }
    }
    if (fields.has('reviewState')) navigation.reviewState = choice('reviewState', OPS_REVIEW_STATES)
    if (fields.has('outcome')) navigation.outcome = choice('outcome', OPS_REVIEW_OUTCOMES)
    return { session, command: { kind: 'navigate', navigation } }
  }
  if (command !== 'preview' && command !== 'save-review') throw new Error('Unknown form command.')
  exact(['jobUuid', 'expectedRevision', 'expectedSnapshotId', 'requestId', 'action', 'outcome', 'clientReason', 'internalReason', 'explanation', 'evidenceBasis', 'sourceAndDate', 'nextCheck', 'decisionExplanation', 'acknowledgedEvidence', 'evidenceId', ...RETURN_FIELDS])
  const action = text('action', 16), outcome = text('outcome', 32)
  const evidenceBasis = action === 'correct' && !fields.has('evidenceBasis') ? 'Unknown' : text('evidenceBasis', 32)
  if (!['confirm', 'correct', 'keep_unknown'].includes(action) || !OUTCOMES.includes(outcome as LossOutcome) || !EVIDENCE_BASES.includes(evidenceBasis as EvidenceBasis)) throw new Error('Invalid human review selection.')
  const nextCheck = text('nextCheck', 10, false)
  if (nextCheck && !validEvidenceDate(nextCheck)) throw new Error('Invalid next-check date.')
  const shortExplanation = text('explanation', 8000, false)
  const explanation = action === 'correct' && !fields.has('decisionExplanation') ? shortExplanation : text('decisionExplanation', 8000, false)
  const acknowledged = text('acknowledgedEvidence', 2, false)
  if (acknowledged && acknowledged !== 'on') throw new Error('Invalid evidence acknowledgement.')
  const evidenceIds = fields.get('evidenceId') ?? []
  if (new Set(evidenceIds).size !== evidenceIds.length || evidenceIds.some(value => !value.trim() || value.length > 128 || /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value))) throw new Error('Invalid evidence selection.')
  const clientReason = action === 'correct' && !fields.has('clientReason') && outcome !== 'Lost'
    ? outcome === 'RG declined / no quote' ? 'Not applicable' : 'Unknown'
    : text('clientReason', 8000, false)
  const returnTo = returnNavigation()
  return { session, ...(returnTo ? { returnTo } : {}), command: { kind: command, input: {
    jobUuid: uuid('jobUuid'), expectedRevision: integer('expectedRevision', 0, Number.MAX_SAFE_INTEGER), expectedSnapshotId: uuid('expectedSnapshotId'), requestId: uuid('requestId'),
    action: action as DecisionAction, evidenceIds, explanation, acknowledgedEvidence: acknowledged === 'on',
    values: { outcome: outcome as LossOutcome, clientReason, internalReason: text('internalReason', 8000, false),
      explanation: action === 'keep_unknown' ? explanation : shortExplanation, evidenceBasis: evidenceBasis as EvidenceBasis,
      sourceAndDate: text('sourceAndDate', 8000, false), reviewerAndDate: '', nextCheck: nextCheck || null },
  } } }
}
