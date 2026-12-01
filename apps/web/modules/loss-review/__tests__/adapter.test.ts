import { describe, expect, it } from 'vitest'
import { parseSavedPacket } from '../adapter'
import { emptyReviewValues } from '../domain'

const mapping = { cases: [{ uuid: '00000000-0000-4000-8000-000000000410', job_number: 'SYN-410' }] }
const metadata = { sourceReference: 'Fictional packet', coverage: 'Fictional notes only' }
const makePacket = () => ({ schema_version: 1, source_as_of: '2026-12-01', send_enabled: false, live_changes_enabled: false, reminders: 'On hold', queued_messages: [], rows: [{ jobNumber: 'SYN-410', confirmed: { ...emptyReviewValues(), explanation: '  Preserve exact legacy whitespace  ', nextCheck: 46000 }, suggestion: emptyReviewValues(), evidence: [], uncertainty: ['Missing source bodies'] }] })

describe('saved loss-review packet adapter', () => {
  it('uses the explicit stable UUID mapping and preserves legacy fields without normalization', () => {
    const raw = makePacket()
    const before = JSON.stringify(raw)
    const packet = parseSavedPacket(raw, mapping, metadata)
    expect(packet.cases[0]).toMatchObject({ jobUuid: '00000000-0000-4000-8000-000000000410', jobNumber: 'SYN-410', legacy: { explanation: '  Preserve exact legacy whitespace  ', nextCheck: 46000 }, suggestion: null })
    expect(JSON.stringify(raw)).toBe(before)
    expect(packet.importHash).toMatch(/^[a-f0-9]{64}$/)
  })

  it('retains exact supplied JSON bytes and binds changed inputs to different import identities', () => {
    const compact = JSON.stringify(makePacket()), spaced = JSON.stringify(makePacket(), null, 2)
    const first = parseSavedPacket(compact, mapping, metadata), second = parseSavedPacket(spaced, mapping, metadata)
    expect(first.rawPacketText).toBe(compact)
    expect(second.rawPacketText).toBe(spaced)
    expect(first.importHash).not.toBe(second.importHash)
  })

  it('rejects enabled operational flags, pending messages and invalid snapshot dates', () => {
    expect(() => parseSavedPacket({ ...makePacket(), send_enabled: true }, mapping, metadata)).toThrow(/held/)
    expect(() => parseSavedPacket({ ...makePacket(), live_changes_enabled: true }, mapping, metadata)).toThrow(/held/)
    expect(() => parseSavedPacket({ ...makePacket(), queued_messages: ['historical queue'] }, mapping, metadata)).toThrow(/held/)
    expect(() => parseSavedPacket({ ...makePacket(), source_as_of: '2026-02-30' }, mapping, metadata)).toThrow(/source date/)
  })

  it('rejects duplicate, missing and cross-job identities rather than guessing', () => {
    expect(() => parseSavedPacket(makePacket(), { cases: [] }, metadata)).toThrow(/mapped identity/)
    expect(() => parseSavedPacket(makePacket(), { cases: [mapping.cases[0], mapping.cases[0]] }, metadata)).toThrow(/unique/)
    const raw = makePacket()
    raw.rows.push(raw.rows[0])
    expect(() => parseSavedPacket(raw, mapping, metadata)).toThrow(/mapped identity/)
    expect(() => parseSavedPacket({ ...makePacket(), rows: [{ ...makePacket().rows[0], evidence: [{ jobNumber: 'OTHER', sourceId: 'note' }] }] }, mapping, metadata)).toThrow(/belong/)
  })

  it('retains a supported suggestion separately and abstains on unresolved or contradictory sources', () => {
    const source = { sourceId: 'note-1', evidenceDate: '2026-12-01', basis: 'Client-confirmed', text: 'We rejected the quote because it exceeded our budget.' }
    const suggestion = { ...emptyReviewValues(), outcome: 'Lost', clientReason: 'Price / budget', explanation: source.text, evidenceBasis: source.basis, sourceAndDate: 'note-1 / 2026-12-01' }
    const raw = { ...makePacket(), rows: [{ ...makePacket().rows[0], suggestion, evidence: [source] }] }
    expect(parseSavedPacket(raw, mapping, metadata).cases[0].suggestion).toMatchObject({ outcome: 'Lost', clientReason: 'Price / budget', reviewerAndDate: '' })
    const conflict = { ...source, sourceId: 'note-2', evidenceDate: '2026-12-02', text: 'We chose another supplier.' }
    expect(parseSavedPacket({ ...raw, rows: [{ ...raw.rows[0], evidence: [source, conflict] }] }, mapping, metadata).cases[0].suggestion).toBeNull()
    expect(parseSavedPacket({ ...raw, rows: [{ ...raw.rows[0], evidence: [{ ...source, text: 'Perhaps price was the issue?' }] }] }, mapping, metadata).cases[0].suggestion).toBeNull()
    expect(parseSavedPacket({ ...raw, rows: [{ ...raw.rows[0], evidence: [{ ...source, evidenceDate: '2026-02-30' }] }] }, mapping, metadata).cases[0].suggestion).toBeNull()
    expect(() => parseSavedPacket({ ...raw, rows: [{ ...raw.rows[0], evidence: [source, source] }] }, mapping, metadata)).toThrow(/Duplicate evidence/)
  })
})
