import { EVIDENCE_BASES, OUTCOMES, UUID, validEvidenceDate, type DecisionAction, type EvidenceBasis, type LossOutcome } from '@/modules/loss-review/domain'
import type { OpsNavigation, OpsSubmission } from './contracts'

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
  const session = text('session', 4096), command = text('command', 16)
  if (command === 'save') {
    exact(['previewToken'])
    return { session, command: { kind: 'save', previewToken: text('previewToken', 1024 * 1024) } }
  }
  if (command === 'navigate') {
    const view = text('view', 20)
    if (!['home', 'work-orders', 'loss-review', 'loss-detail'].includes(view)) throw new Error('Unknown dashboard.')
    exact(view === 'home' ? ['view'] : view === 'loss-detail' ? ['view', 'jobUuid'] : ['view', 'q', 'page', 'pageSize', ...(view === 'work-orders' ? ['itemsPage'] : [])])
    const navigation: OpsNavigation = { view: view as OpsNavigation['view'] }
    if (view === 'loss-detail') navigation.jobUuid = uuid('jobUuid')
    if (fields.has('q')) navigation.q = text('q', 100, false)
    if (fields.has('page')) navigation.page = integer('page', 1, 10000)
    if (fields.has('itemsPage')) navigation.itemsPage = integer('itemsPage', 1, 10000)
    if (fields.has('pageSize')) {
      const size = integer('pageSize', 25, 100)
      if (![25, 50, 100].includes(size)) throw new Error('Unsupported page size.')
      navigation.pageSize = size
    }
    return { session, command: { kind: 'navigate', navigation } }
  }
  if (command !== 'preview') throw new Error('Unknown form command.')
  exact(['jobUuid', 'expectedRevision', 'expectedSnapshotId', 'requestId', 'action', 'outcome', 'clientReason', 'internalReason', 'explanation', 'evidenceBasis', 'sourceAndDate', 'nextCheck', 'decisionExplanation', 'acknowledgedEvidence', 'evidenceId'])
  const action = text('action', 16), outcome = text('outcome', 32), evidenceBasis = text('evidenceBasis', 32)
  if (!['confirm', 'correct', 'keep_unknown'].includes(action) || !OUTCOMES.includes(outcome as LossOutcome) || !EVIDENCE_BASES.includes(evidenceBasis as EvidenceBasis)) throw new Error('Invalid human review selection.')
  const nextCheck = text('nextCheck', 10, false)
  if (nextCheck && !validEvidenceDate(nextCheck)) throw new Error('Invalid next-check date.')
  const explanation = text('decisionExplanation', 8000, false), acknowledged = text('acknowledgedEvidence', 2, false)
  if (acknowledged && acknowledged !== 'on') throw new Error('Invalid evidence acknowledgement.')
  const evidenceIds = fields.get('evidenceId') ?? []
  if (new Set(evidenceIds).size !== evidenceIds.length || evidenceIds.some(value => !value.trim() || value.length > 128 || /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value))) throw new Error('Invalid evidence selection.')
  const shortExplanation = text('explanation', 8000, false)
  return { session, command: { kind: 'preview', input: {
    jobUuid: uuid('jobUuid'), expectedRevision: integer('expectedRevision', 0, Number.MAX_SAFE_INTEGER), expectedSnapshotId: uuid('expectedSnapshotId'), requestId: uuid('requestId'),
    action: action as DecisionAction, evidenceIds, explanation, acknowledgedEvidence: acknowledged === 'on',
    values: { outcome: outcome as LossOutcome, clientReason: text('clientReason', 8000, false), internalReason: text('internalReason', 8000, false),
      explanation: action === 'keep_unknown' ? explanation : shortExplanation, evidenceBasis: evidenceBasis as EvidenceBasis,
      sourceAndDate: text('sourceAndDate', 8000, false), reviewerAndDate: '', nextCheck: nextCheck || null },
  } } }
}
