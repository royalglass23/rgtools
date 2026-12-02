import type { Board6Display } from './board6'

export const CATEGORIES = ['Price / budget', 'Chose another supplier', 'Lead time / availability', 'Project cancelled', 'Main contractor lost tender', 'Requirements changed / DIY', 'Other'] as const
export const OUTCOMES = ['Lost', 'On hold', 'No response', 'RG declined / no quote', 'Unknown'] as const
export const EVIDENCE_BASES = ['Client-confirmed', 'Staff-relayed', 'Internal decision', 'Follow-up log', 'Unknown'] as const
export type LossOutcome = typeof OUTCOMES[number]
export type EvidenceBasis = typeof EVIDENCE_BASES[number]
export type DecisionAction = 'confirm' | 'correct' | 'keep_unknown'
export type ReviewState = 'Needs review' | 'Existing entry needs reconciliation' | 'Confirmed' | 'Reviewed — Unknown'
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export interface LossReviewValues {
  outcome: LossOutcome
  clientReason: string
  internalReason: string
  explanation: string
  evidenceBasis: EvidenceBasis
  sourceAndDate: string
  reviewerAndDate: string
  nextCheck: string | null
}
export interface LossEvidence {
  sourceId: string
  evidenceDate: string | null
  basis: string
  text: string | null
  sourceReference: string | null
  synthetic: boolean
}
export interface LossDecision {
  id: string
  revision: number
  action: DecisionAction
  values: LossReviewValues
  evidenceIds: string[]
  explanation: string
  actorId: string
  reviewerName: string
  reviewedAt: string
  snapshotId: string
}
export interface LossReviewCase {
  jobUuid: string
  jobNumber: string
  board6?: Board6Display | null
  customer: string | null
  site: string | null
  snapshotId: string
  sourceAsOf: string
  generatedAt: string | null
  importedAt: string
  coverage: string
  legacy: Record<string, unknown>
  incomingLegacy: Record<string, unknown>
  suggestion: LossReviewValues | null
  evidence: LossEvidence[]
  uncertainty: string[]
  decision: LossDecision | null
  history: LossDecision[]
  revision: number
  reviewState: ReviewState
  needsRereview: boolean
  legacyConflict: boolean
  sourceKind?: 'manual-import' | 'kanban-bot'
  inLatestPublication?: boolean
  publicationId?: string | null
  publicationReceivedAt?: string | null
}
export interface SaveDecisionInput {
  jobUuid: string
  expectedRevision: number
  expectedSnapshotId: string
  requestId: string
  action: DecisionAction
  values: LossReviewValues
  evidenceIds: string[]
  explanation: string
  acknowledgedEvidence: boolean
}
export interface LossReviewActor { id: string; name: string }
export class LossReviewError extends Error {
  constructor(message: string, public readonly code: 'invalid' | 'conflict' | 'not_found' = 'invalid') {
    super(message)
    this.name = 'LossReviewError'
  }
}

export function emptyReviewValues(): LossReviewValues {
  return { outcome: 'Unknown', clientReason: 'Unknown', internalReason: '', explanation: '', evidenceBasis: 'Unknown', sourceAndDate: '', reviewerAndDate: '', nextCheck: null }
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
export function validEvidenceDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}
export function legacyReviewValues(raw: Record<string, unknown>): LossReviewValues {
  const values = emptyReviewValues()
  for (const key of ['clientReason', 'internalReason', 'explanation', 'sourceAndDate', 'reviewerAndDate'] as const) {
    if (typeof raw[key] === 'string') values[key] = raw[key]
  }
  if (OUTCOMES.includes(raw.outcome as LossOutcome)) values.outcome = raw.outcome as LossOutcome
  if (EVIDENCE_BASES.includes(raw.evidenceBasis as EvidenceBasis)) values.evidenceBasis = raw.evidenceBasis as EvidenceBasis
  if (typeof raw.nextCheck === 'string') values.nextCheck = raw.nextCheck
  return values
}
export function currentReviewValues(row: LossReviewCase): LossReviewValues {
  return row.decision?.values ?? legacyReviewValues(row.legacy)
}
export function hasLegacyEntry(raw: Record<string, unknown>): boolean {
  const defaults = emptyReviewValues()
  return Object.entries(defaults).some(([key, value]) => raw[key] !== undefined && raw[key] !== value)
}
export function sameReviewValues(a: LossReviewValues, b: LossReviewValues): boolean {
  return (['outcome', 'clientReason', 'internalReason', 'explanation', 'evidenceBasis', 'sourceAndDate', 'nextCheck'] as const).every(key => a[key] === b[key])
}
export function canKeepUnknown(row: LossReviewCase): boolean {
  const current = currentReviewValues(row)
  return !row.legacyConflict && current.clientReason === 'Unknown' && !current.internalReason.trim() && current.outcome !== 'RG declined / no quote' && current.outcome !== 'Lost'
}
export function canConfirm(row: LossReviewCase): boolean {
  if (!row.suggestion || row.suggestion.outcome === 'Unknown' || row.legacyConflict) return false
  if ((row.decision || hasLegacyEntry(row.legacy)) && !sameReviewValues(currentReviewValues(row), row.suggestion)) return false
  try {
    const values = { ...row.suggestion, nextCheck: ['No response', 'On hold'].includes(row.suggestion.outcome) ? row.suggestion.nextCheck ?? '2099-01-01' : row.suggestion.nextCheck }
    validateValues(values, row.evidence.map(item => item.sourceId), row.evidence)
    return true
  } catch { return false }
}

function readValues(raw: unknown): LossReviewValues {
  if (!isRecord(raw) || !OUTCOMES.includes(raw.outcome as LossOutcome) || !EVIDENCE_BASES.includes(raw.evidenceBasis as EvidenceBasis)) throw new LossReviewError('Choose a valid outcome and evidence basis.')
  for (const key of ['clientReason', 'internalReason', 'explanation', 'sourceAndDate', 'reviewerAndDate']) {
    if (typeof raw[key] !== 'string' || raw[key].length > 8000) throw new LossReviewError('Review fields must contain valid text.')
  }
  if (raw.nextCheck !== null && !validEvidenceDate(raw.nextCheck)) throw new LossReviewError('Enter a valid next-check date.')
  return { outcome: raw.outcome as LossOutcome, clientReason: raw.clientReason as string, internalReason: raw.internalReason as string, explanation: raw.explanation as string, evidenceBasis: raw.evidenceBasis as EvidenceBasis, sourceAndDate: raw.sourceAndDate as string, reviewerAndDate: '', nextCheck: raw.nextCheck as string | null }
}
function validateValues(values: LossReviewValues, selectedIds: string[], evidence: LossEvidence[]) {
  if (!values.explanation.trim()) throw new LossReviewError('Add a short explanation.')
  if (values.outcome === 'Unknown') {
    if (values.clientReason !== 'Unknown' || values.internalReason.trim()) throw new LossReviewError('Unknown outcome must keep the client reason Unknown and internal reason empty.')
    return
  }
  if (!values.sourceAndDate.trim()) throw new LossReviewError('Add the evidence source and date.')
  if (['No response', 'On hold'].includes(values.outcome) && !validEvidenceDate(values.nextCheck)) throw new LossReviewError('Add a valid next-check date.')
  if (values.outcome === 'Lost' && !CATEGORIES.includes(values.clientReason as typeof CATEGORIES[number])) throw new LossReviewError('Choose one client lost reason.')
  if (['No response', 'On hold'].includes(values.outcome) && values.clientReason !== 'Unknown') throw new LossReviewError('No response and On hold must keep the client reason Unknown.')
  if (values.outcome === 'RG declined / no quote') {
    if (values.clientReason !== 'Not applicable' || !values.internalReason.trim() || values.evidenceBasis !== 'Internal decision') throw new LossReviewError('Record a separate internal decline reason with Internal decision evidence and client reason Not applicable.')
  } else if (values.internalReason.trim()) throw new LossReviewError('Internal reason is only for RG declined / no quote.')
  const required = values.outcome === 'No response' ? ['Follow-up log'] : values.outcome === 'RG declined / no quote' ? ['Internal decision'] : ['Client-confirmed', 'Staff-relayed']
  if (!required.includes(values.evidenceBasis)) throw new LossReviewError('Use evidence appropriate to this outcome.')
  const selected = evidence.filter(item => selectedIds.includes(item.sourceId))
  if (!selected.length || selected.some(item => !item.sourceId.trim() || !validEvidenceDate(item.evidenceDate) || !item.text?.trim() || !required.includes(item.basis))) throw new LossReviewError('Select available supporting evidence with a source, valid date and appropriate basis.')
  if (selected.some(item => item.basis === 'Staff-relayed' && !/^Client said:\s*\S/i.test(item.text ?? ''))) throw new LossReviewError('Staff-relayed evidence needs explicit client attribution.')
}

export function validateDecision(input: SaveDecisionInput, row: LossReviewCase, actor: LossReviewActor, now = new Date()): { values: LossReviewValues; reviewState: ReviewState } {
  if (!isRecord(input) || !UUID.test(input.jobUuid) || !UUID.test(input.expectedSnapshotId) || !UUID.test(input.requestId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || !['confirm', 'correct', 'keep_unknown'].includes(input.action)) throw new LossReviewError('Invalid review request.')
  if (!UUID.test(actor.id) || !actor.name.trim() || !Number.isFinite(now.getTime())) throw new LossReviewError('A valid reviewer and review time are required.')
  if (input.jobUuid !== row.jobUuid || input.expectedRevision !== row.revision || input.expectedSnapshotId !== row.snapshotId) throw new LossReviewError('This review changed. Reload the job before saving.', 'conflict')
  if (!Array.isArray(input.evidenceIds) || input.evidenceIds.some(id => typeof id !== 'string') || new Set(input.evidenceIds).size !== input.evidenceIds.length || input.evidenceIds.some(id => !row.evidence.some(item => item.sourceId === id))) throw new LossReviewError('Select evidence belonging to this job and snapshot.')
  if (typeof input.explanation !== 'string' || input.explanation.length > 8000) throw new LossReviewError('Add a valid review explanation.')
  const values = readValues(input.values)
  if (input.action === 'confirm') {
    if (!row.suggestion || row.suggestion.outcome === 'Unknown' || row.legacyConflict) throw new LossReviewError('There is no confirmable suggestion. Use Correct or Keep Unknown.')
    const suggestion = { ...row.suggestion, nextCheck: values.nextCheck }
    if (!sameReviewValues(values, suggestion)) throw new LossReviewError('Confirm must retain the reviewed suggestion. Use Correct to change it.')
    if ((row.decision || hasLegacyEntry(row.legacy)) && !sameReviewValues(values, currentReviewValues(row))) throw new LossReviewError('Use Correct to change an existing staff decision.')
  }
  if (input.action === 'keep_unknown') {
    if (!canKeepUnknown(row)) throw new LossReviewError('Keep Unknown cannot clear an existing staff reason. Use Correct.')
    if (!['Unknown', 'No response', 'On hold'].includes(values.outcome) || values.clientReason !== 'Unknown' || values.internalReason.trim()) throw new LossReviewError('Keep Unknown must retain an unknown client reason.')
    const currentOutcome = currentReviewValues(row).outcome
    if (currentOutcome !== 'Unknown' && values.outcome !== currentOutcome) throw new LossReviewError('Keep Unknown must preserve the existing outcome.')
    if (values.outcome !== 'Unknown' && currentOutcome === 'Unknown' && values.outcome !== row.suggestion?.outcome) throw new LossReviewError('Use Correct to establish a different review outcome.')
    if (!input.explanation.trim()) throw new LossReviewError('Explain why the reason remains Unknown.')
  }
  if (input.action === 'correct' && (row.decision || hasLegacyEntry(row.legacy) || row.legacyConflict) && !input.explanation.trim()) throw new LossReviewError('Explain the correction to the existing staff entry.')
  validateValues(values, input.evidenceIds, row.evidence)
  if (values.outcome !== 'Unknown' && input.acknowledgedEvidence !== true) throw new LossReviewError('Review the source attribution and context before saving.')
  values.reviewerAndDate = `${actor.name} / ${now.toISOString()}`
  return { values, reviewState: values.clientReason === 'Unknown' ? 'Reviewed — Unknown' : 'Confirmed' }
}
