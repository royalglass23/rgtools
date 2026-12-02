import { describe, expect, it } from 'vitest'
import { emptyReviewValues, validateDecision, type LossReviewCase, type SaveDecisionInput } from '../domain'

const jobUuid = '00000000-0000-4000-8000-000000000410'
const snapshotId = '00000000-0000-4000-8000-000000000411'
const actor = { id: '00000000-0000-4000-8000-000000000412', name: 'Fictional Admin' }
const evidence = { sourceId: 'note-1', evidenceDate: '2026-12-01', basis: 'Client-confirmed', text: 'We chose another supplier because their price was lower.', sourceReference: null, synthetic: true }
const price = { ...emptyReviewValues(), outcome: 'Lost' as const, clientReason: 'Price / budget', explanation: evidence.text, evidenceBasis: 'Client-confirmed' as const, sourceAndDate: 'note-1 / 2026-12-01' }
const row = (): LossReviewCase => ({ jobUuid, jobNumber: 'SYN-410', customer: null, site: null, snapshotId, sourceAsOf: '2026-12-01', generatedAt: null, importedAt: '2026-12-01T01:00:00.000Z', coverage: 'Fictional notes only', legacy: { ...emptyReviewValues(), jobNumber: 'SYN-410' }, incomingLegacy: { ...emptyReviewValues(), jobNumber: 'SYN-410' }, suggestion: price, evidence: [evidence], uncertainty: [], decision: null, history: [], revision: 0, reviewState: 'Needs review', needsRereview: false, legacyConflict: false })
const input = (): SaveDecisionInput => ({ jobUuid, expectedRevision: 0, expectedSnapshotId: snapshotId, requestId: '00000000-0000-4000-8000-000000000413', action: 'confirm', values: price, evidenceIds: ['note-1'], explanation: '', acknowledgedEvidence: true })

describe('human loss-review contract', () => {
  it('confirms the exact reviewed suggestion with server-derived reviewer and date', () => {
    const result = validateDecision(input(), row(), actor, new Date('2026-12-01T02:00:00.000Z'))
    expect(result.values).toMatchObject({ outcome: 'Lost', clientReason: 'Price / budget', reviewerAndDate: 'Fictional Admin / 2026-12-01T02:00:00.000Z' })
    expect(result.reviewState).toBe('Confirmed')
  })

  it.each(['Price / budget', 'Chose another supplier', 'Lead time / availability', 'Project cancelled', 'Main contractor lost tender', 'Requirements changed / DIY', 'Other'])('accepts an explicit human correction to the agreed category %s', category => {
    const request = { ...input(), action: 'correct' as const, values: { ...price, clientReason: category } }
    expect(validateDecision(request, row(), actor).values.clientReason).toBe(category)
  })

  it('requires a source body, valid calendar date, appropriate basis and human evidence acknowledgement', () => {
    for (const broken of [{ ...evidence, text: null }, { ...evidence, evidenceDate: '2026-02-30' }, { ...evidence, basis: 'Internal decision' }]) {
      expect(() => validateDecision(input(), { ...row(), evidence: [broken] }, actor)).toThrow(/evidence/)
    }
    expect(() => validateDecision({ ...input(), acknowledgedEvidence: false }, row(), actor)).toThrow(/attribution/)
    expect(() => validateDecision({ ...input(), evidenceIds: ['other-job-note'] }, row(), actor)).toThrow(/belonging/)
  })

  it('rejects invented staff attribution and changed Confirm values', () => {
    const staff = { ...evidence, basis: 'Staff-relayed' }
    expect(() => validateDecision({ ...input(), action: 'correct', values: { ...price, evidenceBasis: 'Staff-relayed' } }, { ...row(), evidence: [staff] }, actor)).toThrow(/attribution/)
    expect(() => validateDecision({ ...input(), values: { ...price, clientReason: 'Other' } }, row(), actor)).toThrow(/Use Correct/)
  })

  it('preserves existing staff reasons until an explicit explained correction', () => {
    const existing = { ...row(), legacy: { ...price, clientReason: 'Other', reviewerAndDate: 'Original reviewer / original date' } }
    expect(() => validateDecision(input(), existing, actor)).toThrow(/Correct/)
    const unknown = { ...input(), action: 'keep_unknown' as const, values: { ...emptyReviewValues(), explanation: 'Missing current evidence' }, explanation: 'Missing current evidence' }
    expect(() => validateDecision(unknown, existing, actor)).toThrow(/cannot clear/)
    expect(() => validateDecision({ ...input(), action: 'correct', values: { ...emptyReviewValues(), explanation: 'Source was attributed to the wrong client' } }, existing, actor)).toThrow(/Explain the correction/)
    const result = validateDecision({ ...input(), action: 'correct', values: { ...emptyReviewValues(), explanation: 'Source was attributed to the wrong client' }, explanation: 'Correcting wrong attribution', evidenceIds: [] }, existing, actor)
    expect(result.reviewState).toBe('Reviewed — Unknown')
    expect(existing.legacy.reviewerAndDate).toBe('Original reviewer / original date')
  })

  it('records a reviewed Unknown without inventing evidence or a loss outcome', () => {
    const source = { ...row(), suggestion: null, evidence: [] }
    const request = { ...input(), action: 'keep_unknown' as const, values: { ...emptyReviewValues(), explanation: 'Source bodies unavailable' }, explanation: 'Source bodies unavailable', evidenceIds: [], acknowledgedEvidence: false }
    expect(validateDecision(request, source, actor).values).toMatchObject({ outcome: 'Unknown', clientReason: 'Unknown', sourceAndDate: '' })
    expect(() => validateDecision({ ...request, values: price }, source, actor)).toThrow(/unknown client reason/)
  })

  it('keeps no response, hold and internal declines distinct and requires next checks', () => {
    const noResponse = { ...price, outcome: 'No response' as const, clientReason: 'Unknown', evidenceBasis: 'Follow-up log' as const, nextCheck: '2026-12-08' }
    const log = { ...evidence, basis: 'Follow-up log', text: 'No response after three logged follow-up attempts.' }
    expect(validateDecision({ ...input(), action: 'correct', values: noResponse }, { ...row(), evidence: [log] }, actor).values.clientReason).toBe('Unknown')
    expect(() => validateDecision({ ...input(), action: 'correct', values: { ...noResponse, nextCheck: null } }, { ...row(), evidence: [log] }, actor)).toThrow(/next-check/)
    expect(() => validateDecision({ ...input(), action: 'correct', values: { ...noResponse, clientReason: 'Price / budget' } }, { ...row(), evidence: [log] }, actor)).toThrow(/Unknown/)
    const decline = { ...price, outcome: 'RG declined / no quote' as const, clientReason: 'Not applicable', internalReason: 'Capacity', evidenceBasis: 'Internal decision' as const }
    expect(validateDecision({ ...input(), action: 'correct', values: decline }, { ...row(), evidence: [{ ...evidence, basis: 'Internal decision' }] }, actor).values.internalReason).toBe('Capacity')
    expect(() => validateDecision({ ...input(), action: 'correct', values: { ...decline, clientReason: 'Price / budget' } }, row(), actor)).toThrow(/separate internal/)
  })

  it('rejects stale revisions and snapshots without mutating inputs', () => {
    const source = row(), request = input(), before = JSON.stringify({ source, request })
    expect(() => validateDecision({ ...request, expectedRevision: 1 }, source, actor)).toThrow(/Reload/)
    expect(() => validateDecision({ ...request, expectedSnapshotId: '00000000-0000-4000-8000-000000000499' }, source, actor)).toThrow(/Reload/)
    validateDecision(request, source, actor)
    expect(JSON.stringify({ source, request })).toBe(before)
  })
})
