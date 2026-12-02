import { createHash } from 'node:crypto'
import { UUID, isRecord, validEvidenceDate, type LossEvidence } from '@/modules/loss-review/domain'
import type { Board6Display } from '@/modules/loss-review/board6'

export const BOARD6_PUBLICATION_SETTING = 'kanban.loss-review.latest.v1'
export const BOARD6_PUBLICATION_ENTITY = 'kanban.loss-review.publication'
export interface Board6PublicationCase {
  jobUuid: string
  jobNumber: string
  customer: string | null
  site: string | null
  board6: Board6Display['cells'] | null
  evidence: LossEvidence[]
}
export interface Board6Publication {
  schemaVersion: 1
  board: 'loss-review'
  publicationId: string
  requestId?: string
  complete: true
  boardDate: string
  sourceAsOf: string
  generatedAt: string
  coverage: string
  cases: Board6PublicationCase[]
}
export interface Board6PublicationMeta {
  publicationId: string
  boardDate: string
  sourceAsOf: string
  generatedAt: string
  receivedAt: string
  coverage: string
  caseCount: number
  displayCount: number
}
export type Board6PublicationOutcome = 'published' | 'no_change' | 'stale' | 'ambiguous' | 'conflict'
export interface Board6PublicationResult { outcome: Board6PublicationOutcome; publicationId: string; duplicate: boolean }
export interface StoredBoard6Publication { version: 1; hash: string; contentHash: string; meta: Board6PublicationMeta }

function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Invalid Board 6 publication object.')
  return value
}
function exact(value: Record<string, unknown>, keys: string[], optional: string[] = []) {
  if (keys.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !keys.includes(key) && !optional.includes(key))) throw new Error('Invalid Board 6 publication fields.')
}
function databaseText(value: string) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code === 0 || code >= 0xdc00 && code <= 0xdfff) return false
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++index)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
    }
  }
  return true
}
function text(value: unknown, max = 16000, required = false): string {
  if (typeof value !== 'string' || value.length > max || !databaseText(value) || required && !value.trim()) throw new Error('Invalid Board 6 publication text.')
  return value
}
function nullableText(value: unknown, max = 16000): string | null {
  return value === null ? null : text(value, max)
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error('Board 6 timing requires valid UTC ISO timestamps with milliseconds.')
  return value
}
export function parseBoard6Publication(raw: unknown, now = new Date()): Board6Publication {
  const value = object(raw)
  exact(value, ['schemaVersion', 'board', 'publicationId', 'complete', 'boardDate', 'sourceAsOf', 'generatedAt', 'coverage', 'cases'], ['requestId'])
  if (value.schemaVersion !== 1 || value.board !== 'loss-review' || value.complete !== true || typeof value.publicationId !== 'string' || !UUID.test(value.publicationId) || value.requestId !== undefined && (typeof value.requestId !== 'string' || !UUID.test(value.requestId))) throw new Error('Invalid complete Board 6 publication.')
  if (!validEvidenceDate(value.boardDate)) throw new Error('Board 6 needs its explicit valid board date.')
  const sourceAsOf = timestamp(value.sourceAsOf), generatedAt = timestamp(value.generatedAt)
  if (!Number.isFinite(now.getTime()) || sourceAsOf > generatedAt || Date.parse(generatedAt) > now.getTime() + 300000) throw new Error('Invalid Board 6 publication timing.')
  if (!Array.isArray(value.cases) || value.cases.length > 5000) throw new Error('Invalid Board 6 case count.')
  const jobs = new Set<string>(), numbers = new Set<string>()
  let evidenceCount = 0
  const cases = value.cases.map(rawCase => {
    const row = object(rawCase)
    exact(row, ['jobUuid', 'jobNumber', 'customer', 'site', 'board6', 'evidence'])
    if (typeof row.jobUuid !== 'string' || !UUID.test(row.jobUuid)) throw new Error('Board 6 cases need stable job UUIDs.')
    const jobUuid = row.jobUuid.toLowerCase(), jobNumber = text(row.jobNumber, 128, true)
    if (jobs.has(jobUuid) || numbers.has(jobNumber)) throw new Error('Board 6 job UUIDs and references must be unique.')
    jobs.add(jobUuid); numbers.add(jobNumber)
    let board6: Board6Display['cells'] | null = null
    if (row.board6 !== null) {
      if (!Array.isArray(row.board6) || row.board6.length !== 10 || row.board6[0] !== jobNumber) throw new Error('Board 6 cells must retain the ten source columns and matching job reference.')
      board6 = row.board6.map(cell => text(cell)) as Board6Display['cells']
    }
    if (!Array.isArray(row.evidence) || row.evidence.length > 500 || (evidenceCount += row.evidence.length) > 20000) throw new Error('Invalid Board 6 evidence count.')
    const ids = new Set<string>()
    const evidence = row.evidence.map(rawEvidence => {
      const source = object(rawEvidence)
      exact(source, ['sourceId', 'evidenceDate', 'basis', 'text', 'sourceReference', 'synthetic'])
      const sourceId = text(source.sourceId, 128, true)
      if (ids.has(sourceId)) throw new Error('Board 6 evidence source IDs must be unique per job.')
      ids.add(sourceId)
      if (source.evidenceDate !== null && !validEvidenceDate(source.evidenceDate)) throw new Error('Board 6 evidence dates must be valid dates or unavailable.')
      if (typeof source.synthetic !== 'boolean') throw new Error('Board 6 evidence needs an explicit synthetic marker.')
      return { sourceId, evidenceDate: source.evidenceDate as string | null, basis: text(source.basis, 128, true), text: nullableText(source.text), sourceReference: nullableText(source.sourceReference), synthetic: source.synthetic }
    })
    return { jobUuid, jobNumber, customer: nullableText(row.customer), site: nullableText(row.site), board6, evidence }
  })
  return { schemaVersion: 1, board: 'loss-review', publicationId: value.publicationId.toLowerCase(), ...(value.requestId ? { requestId: (value.requestId as string).toLowerCase() } : {}), complete: true, boardDate: value.boardDate, sourceAsOf, generatedAt, coverage: text(value.coverage, 8000, true), cases }
}
function orderedCases(value: Board6Publication): Board6PublicationCase[] {
  return value.cases.map(row => ({ ...row, evidence: row.evidence.slice().sort((a, b) => a.sourceId.localeCompare(b.sourceId)) })).sort((a, b) => a.jobUuid.localeCompare(b.jobUuid))
}
export function board6DeliveryHash(value: Board6Publication): string {
  return createHash('sha256').update(JSON.stringify({ ...value, cases: orderedCases(value) })).digest('hex')
}
export function board6ContentHash(value: Board6Publication): string {
  return createHash('sha256').update(JSON.stringify({ boardDate: value.boardDate, coverage: value.coverage, cases: orderedCases(value) })).digest('hex')
}
