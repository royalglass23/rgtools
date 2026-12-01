export function board6Fixture() {
  return {
    schemaVersion: 1, board: 'loss-review', publicationId: '41100000-0000-4000-8000-000000000001',
    complete: true, sourceAsOf: '2026-12-01T00:00:00.000Z', generatedAt: '2026-12-01T00:01:00.000Z',
    boardDate: '2026-12-01', coverage: 'Fictional complete Board 6 and review continuation; supplied notes only',
    cases: [{ jobUuid: '41100000-0000-4000-8000-000000000010', jobNumber: 'SYN-411',
      customer: 'Fictional feed customer', site: 'Fictional feed address',
      board6: ['SYN-411', 'Fictional feed customer', 'Fictional feed address', '$4,110', '30 Nov', '4 d open · 2 notes · rec n/a', 'C 0 / E 1 / S n/a', 'C 1 / E 2 / S n/a', 'Recorded note — authority unverified', 'Review source'],
      evidence: [{ sourceId: 'fictional-feed-note', evidenceDate: '2026-11-30', basis: 'Client-confirmed',
        text: 'We chose another supplier because their price was lower.', sourceReference: 'Synthetic client note', synthetic: true }],
    }],
  }
}
