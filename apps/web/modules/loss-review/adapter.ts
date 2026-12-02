import { createHash } from 'node:crypto'
import { BOARD6_COLUMNS, type Board6Display } from './board6'
import { EVIDENCE_BASES, OUTCOMES, UUID, emptyReviewValues, isRecord, legacyReviewValues, validEvidenceDate, LossReviewError, type LossEvidence, type LossReviewValues } from './domain'

export interface SavedPacketMetadata { sourceReference: string; coverage: string; generatedAt?: string | null }
export interface NormalizedLossCase {
  jobUuid: string
  jobNumber: string
  board6?: Board6Display | null
  customer: string | null
  site: string | null
  legacy: Record<string, unknown>
  suggestion: LossReviewValues | null
  evidence: LossEvidence[]
  uncertainty: string[]
}
export interface NormalizedLossPacket {
  importHash: string
  sourceHash: string
  mappingHash: string
  rawPacketText: string
  rawMappingText: string
  sourceAsOf: string
  generatedAt: string | null
  sourceReference: string
  coverage: string
  cases: NormalizedLossCase[]
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
function jsonInput(input: unknown): { parsed: unknown; text: string } {
  try {
    const text = typeof input === 'string' ? input : JSON.stringify(input)
    if (!text || text.length > 10_000_000) throw new Error('Invalid size')
    return { parsed: JSON.parse(text) as unknown, text }
  } catch { throw new LossReviewError('Supply a valid saved JSON packet and identity mapping under 10 MB each.') }
}
function dated(value: unknown): value is string {
  return validEvidenceDate(value) || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && validEvidenceDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value)))
}
function requiredText(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 8000) throw new LossReviewError(`A valid ${name} is required.`)
  return value
}
function savedBoard6(mapping: unknown, jobNumbers: Set<string>): Map<string, Board6Display> {
  const rows = new Map<string, Board6Display>()
  if (!isRecord(mapping) || mapping.board6 === undefined) return rows
  const board = mapping.board6
  if (!isRecord(board) || !validEvidenceDate(board.sourceAsOf) || !Array.isArray(board.tables)) throw new LossReviewError('Saved Board 6 needs its source date and original table.')
  const table = board.tables[0]
  if (!isRecord(table) || !Array.isArray(table.heads) || table.heads.length !== BOARD6_COLUMNS.length || table.heads.some((head, index) => head !== BOARD6_COLUMNS[index]) || !Array.isArray(table.rows) || !Array.isArray(table.ids) || table.rows.length !== table.ids.length || table.rows.length > 5000) throw new LossReviewError('Saved Board 6 must retain its ten original columns and row identities.')
  for (let index = 0; index < table.rows.length; index++) {
    const cells = table.rows[index], ids = table.ids[index]
    if (!Array.isArray(cells) || cells.length !== BOARD6_COLUMNS.length || cells.some(cell => typeof cell !== 'string' || cell.length > 8000) || !Array.isArray(ids) || ids.length !== 1 || ids[0] !== cells[0] || !jobNumbers.has(cells[0]) || rows.has(cells[0])) throw new LossReviewError('Saved Board 6 rows must have unique identities matching the explicit job mapping.')
    rows.set(cells[0], { sourceAsOf: board.sourceAsOf, cells: [...cells] as Board6Display['cells'] })
  }
  return rows
}
function evidenceRecord(raw: unknown, jobNumber: string): LossEvidence {
  if (!isRecord(raw) || (raw.jobNumber !== undefined && raw.jobNumber !== jobNumber)) throw new LossReviewError('Evidence must belong to its mapped job.')
  return { sourceId: typeof raw.sourceId === 'string' ? raw.sourceId : '', evidenceDate: typeof raw.evidenceDate === 'string' ? raw.evidenceDate : null, basis: typeof raw.basis === 'string' ? raw.basis : 'Unknown', text: typeof raw.text === 'string' ? raw.text : null, sourceReference: typeof raw.sourceReference === 'string' ? raw.sourceReference : null, synthetic: raw.synthetic === true }
}

// The same whole-statement vocabulary as the reviewed offline prototype. Unsupported
// or conflicting supplied sources keep its suggestion unconfirmable; no extraction runs.
function supportedStatement(source: LossEvidence) {
  if (!source.sourceId.trim() || !validEvidenceDate(source.evidenceDate) || !source.text?.trim()) return null
  let text = source.text.trim()
  if (source.basis === 'Follow-up log' && /^No response after (?:three|\d+) logged follow-up attempts\.?$/i.test(text)) return { outcome: 'No response', clientReason: 'Unknown', internalReason: '' }
  if (source.basis === 'Internal decision') {
    const match = /^RG declined \/ no quote: (Capacity|Unsuitable scope|Commercial concerns)\.?$/i.exec(text)
    return match ? { outcome: 'RG declined / no quote', clientReason: 'Not applicable', internalReason: match[1] } : null
  }
  if (source.basis === 'Staff-relayed') {
    if (!/^Client said:\s*/i.test(text)) return null
    text = text.replace(/^Client said:\s*/i, '')
  } else if (source.basis !== 'Client-confirmed') return null
  if (/^The project is on hold\.?$/i.test(text)) return { outcome: 'On hold', clientReason: 'Unknown', internalReason: '' }
  const rules: [RegExp, string][] = [
    [/^We rejected the quote because it exceeded our budget\.?$/i, 'Price / budget'],
    [/^We chose another supplier because their price was lower\.?$/i, 'Price / budget'],
    [/^We chose another supplier\.?$/i, 'Chose another supplier'],
    [/^We rejected the quote because your lead time could not meet our deadline\.?$/i, 'Lead time / availability'],
    [/^The project has been cancelled\.?$/i, 'Project cancelled'],
    [/^We lost the main contract tender\.?$/i, 'Main contractor lost tender'],
    [/^We are doing the work ourselves instead\.?$/i, 'Requirements changed / DIY'],
    [/^We rejected the quote because the warranty terms did not meet our requirements\.?$/i, 'Other'],
  ]
  const rule = rules.find(([pattern]) => pattern.test(text))
  return rule ? { outcome: 'Lost', clientReason: rule[1], internalReason: '' } : null
}
function savedSuggestion(raw: unknown, evidence: LossEvidence[], jobNumber: string): LossReviewValues | null {
  if (!isRecord(raw) || (raw.jobNumber !== undefined && raw.jobNumber !== jobNumber)) throw new LossReviewError('Each saved suggestion must belong to its mapped job.')
  if (raw.outcome === 'Unknown') return null
  const supported = suggestionFromEvidence(evidence)
  if (!supported) return null
  if (!OUTCOMES.includes(raw.outcome as typeof OUTCOMES[number]) || !EVIDENCE_BASES.includes(raw.evidenceBasis as typeof EVIDENCE_BASES[number])) return null
  if (raw.outcome !== supported.outcome || raw.clientReason !== supported.clientReason || raw.internalReason !== supported.internalReason) return null
  if (raw.evidenceBasis !== supported.evidenceBasis || raw.explanation !== supported.explanation || raw.sourceAndDate !== supported.sourceAndDate) return null
  if (raw.nextCheck !== null && raw.nextCheck !== undefined && !validEvidenceDate(raw.nextCheck)) return null
  return { ...legacyReviewValues(raw), reviewerAndDate: '' }
}

/** The existing conservative whole-statement matcher; never authenticates evidence. */
export function suggestionFromEvidence(evidence: LossEvidence[]): LossReviewValues | null {
  const matches = evidence.map(supportedStatement)
  if (!matches.length || matches.some(item => !item || JSON.stringify(item) !== JSON.stringify(matches[0]))) return null
  const match = matches[0]!
  return { ...emptyReviewValues(), outcome: match.outcome as LossReviewValues['outcome'], clientReason: match.clientReason,
    internalReason: match.internalReason, explanation: evidence.map(source => source.text).join('\n'),
    evidenceBasis: evidence.every(source => source.basis === evidence[0].basis) ? evidence[0].basis as LossReviewValues['evidenceBasis'] : 'Staff-relayed',
    sourceAndDate: evidence.map(source => `${source.sourceId} / ${source.evidenceDate}`).join('; ') }
}

export function parseSavedPacket(rawPacket: unknown, rawMapping: unknown, metadata: SavedPacketMetadata): NormalizedLossPacket {
  const input = jsonInput(rawPacket), mappingInput = jsonInput(rawMapping)
  const packet = input.parsed
  if (!isRecord(packet) || packet.schema_version !== 1 || packet.send_enabled !== false || packet.live_changes_enabled !== false || packet.reminders !== 'On hold' || !Array.isArray(packet.queued_messages) || packet.queued_messages.length !== 0 || !dated(packet.source_as_of) || !Array.isArray(packet.rows) || packet.rows.length > 5000) throw new LossReviewError('A version 1 review-only packet with held sends/live changes and a valid source date is required.')
  if (!isRecord(metadata)) throw new LossReviewError('Saved packet provenance is required.')
  const sourceReference = requiredText(metadata.sourceReference, 'saved source reference')
  const coverage = requiredText(metadata.coverage, 'coverage description')
  const generatedAt = metadata.generatedAt ?? null
  if (generatedAt !== null && !dated(generatedAt)) throw new LossReviewError('Packet generation date must be valid when supplied.')
  const mapping = isRecord(mappingInput.parsed) ? mappingInput.parsed.cases : mappingInput.parsed
  if (!Array.isArray(mapping) || mapping.length > 5000) throw new LossReviewError('Supply the explicit saved job UUID mapping.')
  const identities = new Map<string, { uuid: string; customer: string | null; site: string | null }>()
  const uuids = new Set<string>()
  for (const item of mapping) {
    if (!isRecord(item) || typeof item.uuid !== 'string' || !UUID.test(item.uuid) || typeof item.job_number !== 'string' || !item.job_number.trim() || identities.has(item.job_number) || uuids.has(item.uuid.toLowerCase())) throw new LossReviewError('Saved job references and UUIDs must be complete and unique.')
    identities.set(item.job_number, { uuid: item.uuid.toLowerCase(), customer: typeof item.customer === 'string' ? item.customer : typeof item.company_name === 'string' ? item.company_name : null, site: typeof item.site === 'string' ? item.site : typeof item.job_address === 'string' ? item.job_address : null })
    uuids.add(item.uuid.toLowerCase())
  }
  const board6 = savedBoard6(mappingInput.parsed, new Set(identities.keys()))
  const seen = new Set<string>()
  const cases: NormalizedLossCase[] = packet.rows.map(raw => {
    if (!isRecord(raw) || typeof raw.jobNumber !== 'string' || seen.has(raw.jobNumber) || !identities.has(raw.jobNumber) || !isRecord(raw.confirmed) || !Array.isArray(raw.evidence) || !Array.isArray(raw.uncertainty) || raw.uncertainty.some(item => typeof item !== 'string')) throw new LossReviewError('Each review row needs one mapped identity, saved staff values, evidence and uncertainty.')
    if (raw.confirmed.jobNumber !== undefined && raw.confirmed.jobNumber !== raw.jobNumber) throw new LossReviewError('Saved staff fields must belong to their mapped job.')
    seen.add(raw.jobNumber)
    const identity = identities.get(raw.jobNumber)!
    const evidence = raw.evidence.map(item => evidenceRecord(item, raw.jobNumber as string))
    const sourceIds = evidence.filter(item => item.sourceId.trim()).map(item => item.sourceId)
    if (new Set(sourceIds).size !== sourceIds.length) throw new LossReviewError('Duplicate evidence sources for a job are not allowed.')
    const suggestion = savedSuggestion(raw.suggestion, evidence, raw.jobNumber)
    return { jobUuid: identity.uuid, jobNumber: raw.jobNumber, board6: board6.get(raw.jobNumber) ?? null, customer: identity.customer, site: identity.site, legacy: structuredClone(raw.confirmed), suggestion, evidence, uncertainty: [...raw.uncertainty as string[], ...(suggestion ? [] : ['Missing, conflicting or unsupported evidence; keep Unknown unless a human explicitly corrects the entry.'])] }
  })
  if (cases.length !== identities.size) throw new LossReviewError('Packet rows and saved identity mapping must cover exactly the same jobs.')
  const sourceHash = digest(input.text), mappingHash = digest(mappingInput.text)
  const importHash = digest(JSON.stringify({ sourceHash, mappingHash, sourceReference, coverage, generatedAt }))
  return { importHash, sourceHash, mappingHash, rawPacketText: input.text, rawMappingText: mappingInput.text, sourceAsOf: packet.source_as_of, generatedAt, sourceReference, coverage, cases }
}
