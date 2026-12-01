import { describe, expect, it } from 'vitest'
import { board6ContentHash, board6DeliveryHash, parseBoard6Publication } from '../board6-publication'

const now = new Date('2026-12-01T04:00:00.000Z')
function payload() {
  return { schemaVersion: 1, board: 'loss-review', publicationId: '41100000-0000-4000-8000-000000000001', complete: true,
    boardDate: '2026-12-01', sourceAsOf: '2026-12-01T02:00:00.000Z', generatedAt: '2026-12-01T03:00:00.000Z', coverage: 'Fictional saved notes; SMS unavailable',
    cases: [{ jobUuid: '41100000-0000-4000-8000-000000000010', jobNumber: 'SYN411', customer: 'Fictional Customer', site: 'Fictional Address',
      board6: ['SYN411', 'Fictional Customer', 'Fictional Address', '$1,234', '30 Nov', '12 d open · 3 notes · rec n/a', 'C 0 / E 1 / S n/a', 'n/a', 'Recorded source statement', 'Review source'],
      evidence: [{ sourceId: 'fictional-note', evidenceDate: '2026-11-30', basis: 'Client-confirmed', text: 'We chose another supplier because their price was lower.', sourceReference: 'Synthetic source', synthetic: true }] }],
  }
}

describe('complete Kanban Board 6 publication contract', () => {
  it('accepts source cells and evidence without creating a human reason or reviewer', () => {
    const raw = payload(), before = JSON.stringify(raw)
    const parsed = parseBoard6Publication(raw, now)
    expect(parsed.cases[0].board6).toEqual(['SYN411', 'Fictional Customer', 'Fictional Address', '$1,234', '30 Nov', '12 d open · 3 notes · rec n/a', 'C 0 / E 1 / S n/a', 'n/a', 'Recorded source statement', 'Review source'])
    expect(parsed.cases[0].evidence[0]).toMatchObject({ sourceId: 'fictional-note', evidenceDate: '2026-11-30' })
    expect(parsed.cases[0]).not.toHaveProperty('reviewer')
    expect(parsed.cases[0]).not.toHaveProperty('confirmed')
    expect(JSON.stringify(raw)).toBe(before)
  })
  it.each([
    { complete: false }, { complete: undefined }, { schemaVersion: 2 }, { board: 'work-orders' },
    { reviewer: 'Bot' }, { confirmed: true }, { suggestion: {} }, { publicationId: 'not-a-uuid' },
    { requestId: 'not-a-uuid' }, { boardDate: '2026-02-30' }, { sourceAsOf: '2026-12-01' },
    { generatedAt: '2026-12-01T03:00:00+00:00' }, { sourceAsOf: '2026-12-01T03:30:00.000Z' },
    { generatedAt: '2026-12-01T04:05:00.001Z' }, { coverage: '' }, { cases: null },
  ])('rejects invalid or unauthorized envelope fields %j', change => {
    expect(() => parseBoard6Publication({ ...payload(), ...change }, now)).toThrow()
  })
  it.each([
    { reviewer: 'Bot' }, { legacy: {} }, { suggestion: {} }, { confirmed: {} },
    { jobUuid: 'missing-uuid' }, { jobNumber: '' }, { board6: ['SYN411'] },
    { board6: ['OTHER', '', '', '', '', '', '', '', '', ''] },
  ])('rejects invalid or staff-owned case fields %j', change => {
    const raw = payload()
    expect(() => parseBoard6Publication({ ...raw, cases: [{ ...raw.cases[0], ...change }] }, now)).toThrow()
  })
  it.each([
    { sourceId: '' }, { evidenceDate: '2026-02-30' }, { evidenceDate: '2026-11-30T00:00:00Z' },
    { synthetic: undefined }, { text: 'unsafe\u0000body' }, { sourceReference: '\ud800' },
    { sourceId: 'x'.repeat(129) }, { text: 'x'.repeat(16001) }, { reviewer: 'Bot' },
  ])('rejects invalid evidence %j', change => {
    const raw = payload()
    expect(() => parseBoard6Publication({ ...raw, cases: [{ ...raw.cases[0], evidence: [{ ...raw.cases[0].evidence[0], ...change }] }] }, now)).toThrow()
  })
  it('rejects duplicate job identities, references and per-case evidence IDs', () => {
    const raw = payload(), row = raw.cases[0]
    for (const cases of [[row, row], [row, { ...row, jobUuid: '41100000-0000-4000-8000-000000000011' }],
      [{ ...row, evidence: [row.evidence[0], row.evidence[0]] }]]) {
      expect(() => parseBoard6Publication({ ...raw, cases }, now)).toThrow()
    }
  })
  it('retains unavailable evidence and continuation without inventing dates or bodies', () => {
    const raw = payload()
    const parsed = parseBoard6Publication({ ...raw, boardDate: '2026-12-02', cases: [{ ...raw.cases[0], board6: null,
      evidence: [{ ...raw.cases[0].evidence[0], text: null, evidenceDate: null, sourceReference: null }] }] }, now)
    expect(parsed.boardDate).toBe('2026-12-02')
    expect(parsed.cases[0].board6).toBeNull()
    expect(parsed.cases[0].evidence[0]).toMatchObject({ text: null, evidenceDate: null, sourceReference: null })
    expect(parseBoard6Publication({ ...raw, cases: [] }, now).cases).toEqual([])
  })
  it('bounds case and per-case evidence counts', () => {
    const raw = payload()
    expect(() => parseBoard6Publication({ ...raw, cases: Array(5001).fill(raw.cases[0]) }, now)).toThrow()
    expect(() => parseBoard6Publication({ ...raw, cases: [{ ...raw.cases[0], evidence: Array(501).fill(raw.cases[0].evidence[0]) }] }, now)).toThrow()
  })
  it('hashes reordered source populations identically while binding changed content and delivery identity', () => {
    const raw = payload(), row = raw.cases[0]
    const first = parseBoard6Publication({ ...raw, cases: [{ ...row, evidence: [row.evidence[0], { ...row.evidence[0], sourceId: 'another-note' }] },
      { ...row, jobUuid: '41100000-0000-4000-8000-000000000011', jobNumber: 'SYN412', board6: null }] }, now)
    const reordered = { ...first, cases: first.cases.slice().reverse().map(item => ({ ...item, evidence: item.evidence.slice().reverse() })) }
    expect(board6DeliveryHash(reordered)).toBe(board6DeliveryHash(first))
    expect(board6ContentHash(reordered)).toBe(board6ContentHash(first))
    const nextDelivery = { ...first, publicationId: '41100000-0000-4000-8000-000000000002', generatedAt: '2026-12-01T03:01:00.000Z' }
    expect(board6DeliveryHash(nextDelivery)).not.toBe(board6DeliveryHash(first))
    expect(board6ContentHash(nextDelivery)).toBe(board6ContentHash(first))
    expect(board6ContentHash({ ...first, coverage: 'Different source coverage' })).not.toBe(board6ContentHash(first))
  })
})
