import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { ServiceM8FetchRequest } from '@/lib/servicem8/client'
import { proposalPilotNoteUuid, deliverProposalPilotSummary, syncProposalPilotEngagement } from '../proposal-pilot-note'
import { proposalPilotStorageKey } from '../proposal-pilot'

const jobUuid = '26020800-0000-4000-8000-000000000008'
const noteUuid = proposalPilotNoteUuid(jobUuid)

const dbMocks = vi.hoisted(() => ({
  transaction: vi.fn(), execute: vi.fn(), result: vi.fn(),
  events: vi.fn(), request: vi.fn(),
}))
vi.mock('@/lib/db', () => ({ db: { transaction: dbMocks.transaction } }))
vi.mock('@/lib/servicem8/client', () => ({ createServiceM8WriteRequestFromEnv: () => dbMocks.request }))

function setupServiceM8() {
  const notes = new Map<string, { uuid: string; related_object: string; related_object_uuid: string; note: string; active: number }>()
  const response = (status: number, payload: unknown = null) => ({ ok: status >= 200 && status < 300, status, json: async () => payload })
  const unrelated = { uuid: 'unrelated-note', related_object: 'job', related_object_uuid: jobUuid, active: 1, note: 'Existing staff note' }
  notes.set(unrelated.uuid, unrelated)
  const request = vi.fn<ServiceM8FetchRequest>(async (path, init) => {
    if (path === '/note.json' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      if (notes.has(body.uuid)) return response(409)
      notes.set(body.uuid, { ...body, active: 1 })
      return response(200)
    }
    const match = /^\/dbonote\/([^/]+)\.json$/.exec(path)
    if (!match || !notes.get(match[1])) return response(404)
    const note = notes.get(match[1])!
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      expect(Object.keys(body)).toEqual(['note'])
      notes.set(note.uuid, { ...note, note: body.note })
    }
    return response(200, note)
  })
  return { notes, request, unrelated }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('RGTOOLS_PROPOSAL_PILOT_JOB_UUID', jobUuid)
  dbMocks.transaction.mockImplementation(async (run: (tx: object) => Promise<unknown>) => run({
    execute: dbMocks.execute,
    select: () => ({ from: () => ({ where: () => ({ limit: dbMocks.result }) }) }),
    selectDistinct: () => ({ from: () => ({ where: dbMocks.events }) }),
  }))
  dbMocks.result.mockResolvedValue([{
    id: 'quote-1', code: 'NEWCODE1', key: proposalPilotStorageKey('NEWCODE1'), createdAt: new Date(Date.now() - 10000),
    expiresAt: new Date(Date.now() + 3600000), archivedAt: null,
  }])
})
afterEach(() => vi.unstubAllEnvs())

describe('trusted R260208 activity sync', () => {
  it('turns two distinct events and a replay into one updated, verified note', async () => {
    const { request, notes, unrelated } = setupServiceM8()
    dbMocks.request.mockImplementation(request)
    dbMocks.events.mockResolvedValueOnce([{ type: 'open', page: null }])
      .mockResolvedValue([{ type: 'open', page: null }, { type: 'page_view', page: 1 }, { type: 'open', page: null }])
    await expect(syncProposalPilotEngagement()).resolves.toEqual({ status: 'created', noteUuid })
    expect(notes.get(noteUuid)?.note).toContain('Proposal opened.')
    expect(notes.get(noteUuid)?.note).not.toContain('Quote details viewed.')
    await expect(syncProposalPilotEngagement()).resolves.toEqual({ status: 'updated', noteUuid })
    await expect(syncProposalPilotEngagement()).resolves.toEqual({ status: 'unchanged', noteUuid })
    expect(notes.get(noteUuid)?.note).toContain('Quote details viewed.')
    expect(notes.get(unrelated.uuid)).toBe(unrelated)
    expect(notes.size).toBe(2)
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST').map(([path]) => path))
      .toEqual(['/note.json', `/dbonote/${noteUuid}.json`])
    expect(dbMocks.execute).toHaveBeenCalledTimes(3)
    const activitySelection = new PgDialect().sqlToQuery(dbMocks.events.mock.calls[0][0])
    expect(activitySelection.sql).toContain('"quote_events"."ip_hash"')
    expect(activitySelection.params).toContain('proposal-pilot')
  })

  it('leaves the job alone without a valid pilot artifact and without an open', async () => {
    dbMocks.result.mockResolvedValueOnce([{ code: 'NEWCODE1', key: 'quotes/NEWCODE1/file.pdf',
      expiresAt: new Date(Date.now() + 3600000), archivedAt: null }])
    await expect(syncProposalPilotEngagement()).rejects.toThrow('No active protected')
    dbMocks.events.mockResolvedValueOnce([{ type: 'page_view', page: 1 }])
    await expect(syncProposalPilotEngagement()).resolves.toEqual({ status: 'no-activity' })
    expect(dbMocks.request).not.toHaveBeenCalled()
  })
})

describe('pilot ServiceM8 note delivery', () => {
  it('reconciles an ambiguous create by reading the exact UUID and will not downgrade the summary', async () => {
    const { request, notes } = setupServiceM8()
    const ambiguous: ServiceM8FetchRequest = async (path, init) => {
      const reply = await request(path, init)
      if (path === '/note.json') throw new Error('Lost response after create')
      return reply
    }
    await expect(deliverProposalPilotSummary(jobUuid, true, ambiguous)).resolves.toEqual({ status: 'created', noteUuid })
    await expect(deliverProposalPilotSummary(jobUuid, false, request)).resolves.toEqual({ status: 'unchanged', noteUuid })
    expect(notes.get(noteUuid)?.note).toContain('Quote details viewed.')
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  })

  it('refuses another job or staff note on the target identifier', async () => {
    const { request, notes, unrelated } = setupServiceM8()
    await expect(deliverProposalPilotSummary('00000000-0000-0000-0000-000000000001', true, request)).rejects.toThrow('restricted')
    notes.set(noteUuid, { ...unrelated, uuid: noteUuid })
    await expect(deliverProposalPilotSummary(jobUuid, true, request)).rejects.toThrow('unexpected or staff-edited')
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
  })
})
