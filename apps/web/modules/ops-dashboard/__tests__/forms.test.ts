import { describe, expect, it } from 'vitest'
import { parseOpsSubmission } from '../forms'
import { emptyReviewValues } from '@/modules/loss-review/domain'

function form(values: Record<string, string | undefined>) {
  const data = new FormData()
  for (const [key, value] of Object.entries(values)) if (value !== undefined) data.append(key, value)
  return data
}
const previewFields = () => ({ session: 'capability', command: 'preview', jobUuid: '41200000-0000-4000-8000-000000000001',
  expectedRevision: '2', expectedSnapshotId: '41200000-0000-4000-8000-000000000002', requestId: '41200000-0000-4000-8000-000000000003',
  action: 'keep_unknown', ...Object.fromEntries(Object.entries(emptyReviewValues()).filter(([key]) => key !== 'reviewerAndDate').map(([key, value]) => [key, value ?? ''])),
  decisionExplanation: 'No source body was supplied.' })
describe('Ops Dashboard native POST contract', () => {
  it('accepts bounded read-only quote navigation and rejects quote operations or identities', () => {
    expect(parseOpsSubmission(form({ session: 'capability', command: 'navigate', view: 'quote-tracker', trackedIn: '14', attentionPage: '2', activitySize: '20' })).command)
      .toEqual({ kind: 'navigate', navigation: { view: 'quote-tracker', trackedIn: '14', attentionPage: 2, activitySize: 20 } })
    for (const change of [{ quoteId: 'not-a-uuid' }, { quoteStatus: 'administrator' }, { trackedIn: '365' }, { quoteFrom: 'admin' }, { pageSize: '15' }, { expire: 'true' }]) {
      expect(() => parseOpsSubmission(form({ session: 'capability', command: 'navigate', view: 'quote-detail', quoteId: '41200000-0000-4000-8000-000000000001', ...change }))).toThrow()
    }
  })
  it('retains independent current dashboard pagination and bounded loss filters', () => {
    expect(parseOpsSubmission(form({ session: 'capability', command: 'navigate', view: 'work-orders', pageSize: '5', itemsPageSize: '20', itemsPage: '3', historyPage: '2' })).command)
      .toEqual({ kind: 'navigate', navigation: { view: 'work-orders', pageSize: 5, itemsPageSize: 20, itemsPage: 3, historyPage: 2 } })
    expect(parseOpsSubmission(form({ session: 'capability', command: 'navigate', view: 'loss-review', reviewState: 'Confirmed', outcome: 'Lost', pageSize: '10' })).command)
      .toEqual({ kind: 'navigate', navigation: { view: 'loss-review', reviewState: 'Confirmed', outcome: 'Lost', pageSize: 10 } })
  })
  it('parses versions/update commands without accepting arbitrary source operations', () => {
    expect(parseOpsSubmission(form({ session: 'capability', command: 'version', view: 'loss-review' })).command).toEqual({ kind: 'version', view: 'loss-review' })
    expect(parseOpsSubmission(form({ session: 'capability', command: 'refresh-work-orders' })).command).toEqual({ kind: 'refresh-work-orders' })
    expect(() => parseOpsSubmission(form({ session: 'capability', command: 'refresh-work-orders', jobUuid: previewFields().jobUuid }))).toThrow()
  })
  it('keeps bounded return navigation separate from the signed review save', () => {
    expect(parseOpsSubmission(form({ session: 'capability', command: 'save', previewToken: 'signed-preview', returnQ: 'R260001', returnPage: '3', returnPageSize: '5' })))
      .toEqual({ session: 'capability', command: { kind: 'save', previewToken: 'signed-preview' }, returnTo: { view: 'loss-review', q: 'R260001', page: 3, pageSize: 5 } })
    expect(() => parseOpsSubmission(form({ session: 'capability', command: 'navigate', view: 'loss-review', reviewState: 'Administrator' }))).toThrow()
    expect(() => parseOpsSubmission(form({ session: 'capability', command: 'save', previewToken: 'signed-preview', returnOutcome: 'Invented' }))).toThrow()
  })
  it('parses explicit navigation without putting the session in a URL', () => {
    expect(parseOpsSubmission(form({ session: 'capability', command: 'navigate', view: 'work-orders', q: 'saved source', page: '2', itemsPage: '3', pageSize: '50' })))
      .toEqual({ session: 'capability', command: { kind: 'navigate', navigation: { view: 'work-orders', q: 'saved source', page: 2, itemsPage: 3, pageSize: 50 } } })
  })
  it('accepts only the preview token when saving', () => {
    expect(parseOpsSubmission(form({ session: 'capability', command: 'save', previewToken: 'signed-preview' })))
      .toEqual({ session: 'capability', command: { kind: 'save', previewToken: 'signed-preview' } })
  })
  it('parses a human draft, retains selected evidence and derives no reviewer', () => {
    const data = form({ ...previewFields(), acknowledgedEvidence: 'on' })
    data.append('evidenceId', 'source-1')
    data.append('evidenceId', 'source-2')
    expect(parseOpsSubmission(data).command).toMatchObject({ kind: 'preview', input: {
      action: 'keep_unknown', expectedRevision: 2, evidenceIds: ['source-1', 'source-2'], acknowledgedEvidence: true,
      explanation: 'No source body was supplied.', values: { reviewerAndDate: '', nextCheck: null, explanation: 'No source body was supplied.' },
    } })
  })
  it('accepts a single correction note when outcome-specific controls are omitted', () => {
    const base = { ...previewFields(), command: 'save-review', action: 'correct', clientReason: undefined, evidenceBasis: undefined,
      decisionExplanation: undefined, explanation: 'The reason could not be verified.' }
    expect(parseOpsSubmission(form(base)).command).toMatchObject({ kind: 'save-review', input: {
      explanation: base.explanation,
      values: { clientReason: 'Unknown', evidenceBasis: 'Unknown', explanation: base.explanation },
    } })
    expect(parseOpsSubmission(form({ ...base, outcome: 'RG declined / no quote', evidenceBasis: 'Internal decision' })).command)
      .toMatchObject({ input: { values: { clientReason: 'Not applicable', evidenceBasis: 'Internal decision' } } })
  })
  it.each([
    { command: 'delete' }, { view: 'admin' }, { page: '0' }, { page: '1.5' }, { page: '1e2' },
    { pageSize: '5' }, { jobUuid: 'not-a-uuid' }, { unexpected: 'field' }, { session: '' }, { session: 'x'.repeat(4097) },
  ])('rejects invalid navigation and unknown fields %j', change => {
    expect(() => parseOpsSubmission(form({ session: 'capability', command: 'navigate', view: 'loss-detail', jobUuid: previewFields().jobUuid, ...change }))).toThrow()
  })
  it('rejects duplicate scalar fields, duplicate evidence and file inputs', () => {
    const duplicate = form({ session: 'capability', command: 'navigate', view: 'home' }); duplicate.append('view', 'loss-review')
    const evidence = form(previewFields()); evidence.append('evidenceId', 'same'); evidence.append('evidenceId', 'same')
    const file = form({ session: 'capability', command: 'navigate', view: 'home' }); file.set('session', new File(['secret'], 'file'))
    for (const input of [duplicate, evidence, file]) expect(() => parseOpsSubmission(input)).toThrow()
  })
  it('rejects editable values alongside a signed preview save', () => {
    expect(() => parseOpsSubmission(form({ session: 'capability', command: 'save', previewToken: 'signed', clientReason: 'changed' }))).toThrow()
  })
  it.each([{ action: 'send' }, { outcome: 'arbitrary' }, { evidenceBasis: 'Bot-confirmed' }, { expectedRevision: '-1' },
    { nextCheck: '2026-02-30' }, { acknowledgedEvidence: 'yes' }, { explanation: 'x'.repeat(8001) }, { reviewerAndDate: 'Impersonated' }])('rejects malformed human draft fields %j', change => {
    expect(() => parseOpsSubmission(form({ ...previewFields(), ...change }))).toThrow()
  })
})
