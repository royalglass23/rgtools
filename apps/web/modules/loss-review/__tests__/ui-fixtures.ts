import type { LossReviewCase, LossReviewValues } from '../domain'

export const unknownValues: LossReviewValues = {
  outcome: 'Unknown', clientReason: 'Unknown', internalReason: '', explanation: '',
  evidenceBasis: 'Unknown', sourceAndDate: '', reviewerAndDate: '', nextCheck: null,
}

export function reviewFixture(overrides: Partial<LossReviewCase> = {}): LossReviewCase {
  return {
    jobUuid: '41000000-0000-4000-8000-000000000001', jobNumber: 'TEST410-001',
    customer: 'Fictional customer', site: 'Fictional site',
    snapshotId: '41000000-0000-4000-8000-000000000010', sourceAsOf: '2026-11-25',
    generatedAt: '2026-12-01T00:00:00.000Z', importedAt: '2026-12-01T01:00:00.000Z',
    coverage: 'Synthetic saved evidence only', legacy: { ...unknownValues }, incomingLegacy: { ...unknownValues },
    suggestion: { ...unknownValues, outcome: 'Lost', clientReason: 'Price / budget',
      explanation: 'The client explicitly identified price as the deciding cause.',
      evidenceBasis: 'Client-confirmed', sourceAndDate: 'synthetic-note-1 / 2026-11-24' },
    evidence: [{ sourceId: 'synthetic-note-1', evidenceDate: '2026-11-24',
      basis: 'Client-confirmed', text: 'Your price is above our budget.',
      sourceReference: 'Fictional client message', synthetic: true }],
    uncertainty: ['Evidence authenticity needs human review.'], decision: null,
    history: [], revision: 0, reviewState: 'Needs review', needsRereview: false,
    legacyConflict: false, ...overrides,
  }
}
