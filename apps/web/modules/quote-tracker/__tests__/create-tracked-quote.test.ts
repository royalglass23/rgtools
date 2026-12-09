import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

const mocks = vi.hoisted(() => {
  const selectRows = vi.fn<() => unknown[]>()
  const insertValues = vi.fn()
  const conflictSet = vi.fn()
  const insertReturningRows = vi.fn<() => unknown[]>()
  const auditValues = vi.fn()
  const put = vi.fn()
  const deleteObject = vi.fn()
  const createServiceM8RequestFromEnv = vi.fn()
  const getJobQuoteMeta = vi.fn()
  const getQuoteAttachmentPdf = vi.fn()
  const generateShortCode = vi.fn()
  const resolveClient = vi.fn()

  const db = {
    execute: vi.fn<(query: SQL) => Promise<void>>(),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(() => {
            const rows = Promise.resolve(selectRows())
            return Object.assign(rows, { for: vi.fn(() => rows) })
          }),
        })),
      })),
    })),
    insert: vi.fn((table: unknown) => {
      if (table && typeof table === 'object' && 'action' in table) {
        return {
          values: auditValues,
        }
      }

      return {
        values: insertValues.mockImplementation(() => ({
          onConflictDoUpdate: conflictSet.mockImplementation(() => ({
            returning: vi.fn(() => Promise.resolve(insertReturningRows())),
          })),
        })),
      }
    }),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(() => Promise.resolve()),
      })),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(() => Promise.resolve()),
    })),
    transaction: vi.fn(),
  }

  return {
    auditValues,
    conflictSet,
    createServiceM8RequestFromEnv,
    db,
    deleteObject,
    generateShortCode,
    getJobQuoteMeta,
    getQuoteAttachmentPdf,
    insertReturningRows,
    insertValues,
    put,
    resolveClient,
    selectRows,
  }
})

vi.mock('@/lib/db', () => ({ db: mocks.db }))
vi.mock('@/lib/storage', () => ({
  getStorage: () => ({ put: mocks.put, delete: mocks.deleteObject }),
  getStorageDriver: () => 'memory',
}))
vi.mock('@/lib/servicem8/client', () => ({
  createServiceM8RequestFromEnv: () => mocks.createServiceM8RequestFromEnv(),
  getJobQuoteMeta: (jobUuid: string, request: unknown) => mocks.getJobQuoteMeta(jobUuid, request),
  getQuoteAttachmentPdf: (jobUuid: string, request: unknown) =>
    mocks.getQuoteAttachmentPdf(jobUuid, request),
  resolveJobUuid: vi.fn(),
}))
vi.mock('@/lib/short-code', () => ({
  generateShortCode: (length: number) => mocks.generateShortCode(length),
}))
vi.mock('@/modules/clients/client-resolver', () => ({
  resolveClient: (tx: unknown, input: unknown) => mocks.resolveClient(tx, input),
}))

import { createTrackedQuote, getTrackedQuoteLinkState } from '../create-tracked-quote'

const currentQuote = {
  id: 'quote-1',
  shortCode: 'EXISTING1',
  pdfStorageKey: 'quotes/EXISTING1.pdf',
  archivedAt: null,
  updatedAt: new Date('2026-06-21T00:00:00Z'),
  workOrderId: 'Q260001',
}

describe('createTrackedQuote', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    mocks.db.transaction.mockImplementation(async (callback: (tx: unknown) => unknown) => callback(mocks.db))
    mocks.selectRows.mockReturnValue([])
    process.env.VIEWER_BASE_URL = 'https://quotes.example'
    mocks.createServiceM8RequestFromEnv.mockReturnValue({ request: true })
    mocks.getJobQuoteMeta.mockResolvedValue({
      jobUuid: 'job-1',
      status: 'Quote',
      jobNumber: 'Q260001',
      clientName: 'Acme Ltd',
      companyUuid: 'company-1',
      jobDescription: 'Replace shopfront',
      jobAddress: '12 Glass St',
      quoteValue: '1234.50',
      subtotalExGst: 1073.48,
      totalIncGst: 1234.5,
    })
    mocks.getQuoteAttachmentPdf.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]) })
    mocks.generateShortCode.mockReturnValue('NEWCODE1')
    mocks.insertReturningRows.mockReturnValue([{ id: 'quote-1', shortCode: 'EXISTING1' }])
    mocks.resolveClient.mockResolvedValue({ clientId: 'client-1', contactId: null, matchedExistingClient: true, linked: true })
    mocks.auditValues.mockResolvedValue(undefined)
  })

  it('returns the existing live Tracked Quote without re-downloading the Quote PDF by default', async () => {
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000)
    mocks.selectRows.mockReturnValueOnce([{ ...currentQuote, expiresAt }])

    const result = await createTrackedQuote({ jobUuid: 'job-1' })

    expect(result).toEqual({
      ok: false,
      reason: 'quote_exists',
      message: 'A live tracked quote already exists for this job.',
      link: 'https://quotes.example/q/EXISTING1',
      expiresAt,
    })
    expect(mocks.getJobQuoteMeta).not.toHaveBeenCalled()
    expect(mocks.getQuoteAttachmentPdf).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.db.insert).not.toHaveBeenCalled()
  })

  it('requires explicit confirmation when a native Create reaches an archived quote', async () => {
    mocks.selectRows.mockReturnValueOnce([{
      id: 'quote-1',
      shortCode: 'EXISTING1',
      expiresAt: new Date(Date.now() + 60_000),
      archivedAt: new Date(),
      updatedAt: new Date(),
      pdfStorageKey: null,
    }])

    const result = await createTrackedQuote({ jobUuid: 'job-1', nativeIntent: { kind: 'create' } })

    expect(result).toMatchObject({ ok: false, reason: 'confirmation_required' })
    expect(mocks.getQuoteAttachmentPdf).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
  })

  it('displays an existing non-expiring link without fetching or publishing a PDF', async () => {
    mocks.selectRows.mockReturnValueOnce([{ ...currentQuote, expiresAt: null }])

    await expect(getTrackedQuoteLinkState('job-1')).resolves.toEqual({
      kind: 'live', link: 'https://quotes.example/q/EXISTING1', expiresAt: null, jobNumber: 'Q260001',
    })
    expect(mocks.db.transaction).not.toHaveBeenCalled()
    expect(mocks.getQuoteAttachmentPdf).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
  })

  it('rejects a stale reactivation and preserves access controls on a current confirmation', async () => {
    const archived = { ...currentQuote, expiresAt: new Date(0), archivedAt: new Date(), emailGateEnabled: true }
    mocks.selectRows.mockReturnValueOnce([archived])
    const state = await getTrackedQuoteLinkState('job-1')
    if (state.kind !== 'reactivation') throw new Error('Expected a confirmation revision.')
    const nativeIntent = { kind: 'reactivate', revision: state.revision } as const

    mocks.selectRows.mockReturnValueOnce([{ ...archived, updatedAt: new Date() }])
    await expect(createTrackedQuote({ jobUuid: 'job-1', nativeIntent })).resolves.toMatchObject({
      ok: false, reason: 'confirmation_required',
    })
    expect(mocks.put).not.toHaveBeenCalled()

    mocks.selectRows.mockReturnValueOnce([archived])
    await expect(createTrackedQuote({ jobUuid: 'job-1', nativeIntent, ownerUserId: 'staff-1' })).resolves.toMatchObject({
      ok: true, link: 'https://quotes.example/q/EXISTING1',
    })
    expect(mocks.conflictSet.mock.calls.at(-1)?.[0].set).not.toHaveProperty('emailGateEnabled')
    expect(mocks.auditValues).toHaveBeenCalledWith(expect.objectContaining({
      actorId: 'staff-1', action: 'quote.tracked_created', targetId: 'quote-1',
    }))
  })

  it('reports a missing quote PDF without writing or uploading', async () => {
    mocks.getQuoteAttachmentPdf.mockResolvedValueOnce(null)

    await expect(createTrackedQuote({ jobUuid: 'job-1', nativeIntent: { kind: 'create' } })).resolves.toMatchObject({
      ok: false, reason: 'no_quote_pdf', jobNumber: 'Q260001',
    })
    expect(mocks.db.insert).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
  })

  it('serializes overlapping web and native creation on the same job identity', async () => {
    let transactions = Promise.resolve()
    mocks.db.transaction.mockImplementation((callback: (tx: unknown) => unknown) => {
      const result = transactions.then(() => callback(mocks.db))
      transactions = result.then(() => undefined)
      return result
    })
    mocks.insertReturningRows.mockImplementation(() => {
      const inserted = mocks.insertValues.mock.calls.at(-1)?.[0]
      mocks.selectRows.mockReturnValue([{ ...inserted, id: 'quote-1', archivedAt: null }])
      return [{ id: 'quote-1', shortCode: inserted.shortCode }]
    })

    const results = await Promise.all([
      createTrackedQuote({ jobUuid: 'job-1' }),
      createTrackedQuote({ jobUuid: 'job-1', nativeIntent: { kind: 'create' } }),
    ])
    expect(results[0]).toMatchObject({ ok: true, link: 'https://quotes.example/q/NEWCODE1' })
    expect(results[1]).toMatchObject({ ok: false, reason: 'quote_exists', link: 'https://quotes.example/q/NEWCODE1' })
    expect(mocks.put).toHaveBeenCalledTimes(1)
    expect(mocks.db.execute).toHaveBeenCalledTimes(2)
    for (const [query] of mocks.db.execute.mock.calls) {
      expect(new PgDialect().sqlToQuery(query)).toMatchObject({
        sql: expect.stringContaining("pg_advisory_xact_lock(hashtext('quote-tracker')"),
        params: ['job-1'],
      })
    }
  })

  it('refreshes an existing live Tracked Quote while preserving its short code and expiry', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-22T00:00:00Z'))
    const expiresAt = new Date('2026-06-30T12:00:00Z')
    mocks.selectRows.mockReturnValueOnce([{ ...currentQuote, expiresAt }])

    const result = await createTrackedQuote({ jobUuid: 'job-1', refresh: true })

    expect(mocks.getJobQuoteMeta).toHaveBeenCalledWith('job-1', { request: true })
    expect(mocks.getQuoteAttachmentPdf).toHaveBeenCalledWith('job-1', { request: true })
    expect(mocks.put).toHaveBeenCalledWith(
      expect.stringMatching(/^quotes\/EXISTING1\/[a-f0-9-]+\.pdf$/),
      Buffer.from(new Uint8Array([1, 2, 3])),
      'application/pdf',
    )
    expect(mocks.insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        servicem8Uuid: 'job-1',
        shortCode: 'EXISTING1',
        clientName: 'Acme Ltd',
        clientId: 'client-1',
        servicem8CompanyUuid: 'company-1',
        jobAddress: '12 Glass St',
        quoteValue: '1234.50',
        pdfStorageKey: mocks.put.mock.calls.at(-1)?.[0],
        expiresAt,
      }),
    )
    expect(mocks.conflictSet).toHaveBeenCalledWith({
      target: expect.anything(),
      set: expect.objectContaining({
        shortCode: 'EXISTING1',
        clientId: 'client-1',
        servicem8CompanyUuid: 'company-1',
        quoteValue: '1234.50',
        pdfStorageKey: mocks.put.mock.calls.at(-1)?.[0],
        expiresAt,
      }),
    })
    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        quoteId: 'quote-1',
        shortCode: 'EXISTING1',
        link: 'https://quotes.example/q/EXISTING1',
        expiresAt,
      }),
    )
    expect(mocks.deleteObject).toHaveBeenCalledWith(currentQuote.pdfStorageKey)
  })

  it('preserves the published PDF if the database work rolls back after a replacement upload', async () => {
    mocks.selectRows.mockReturnValueOnce([{ ...currentQuote, expiresAt: new Date(Date.now() + 60_000) }])
    mocks.auditValues.mockRejectedValueOnce(new Error('Audit unavailable'))

    await expect(createTrackedQuote({ jobUuid: 'job-1', refresh: true })).rejects.toThrow('Audit unavailable')
    const newKey = mocks.put.mock.calls.at(-1)?.[0]
    expect(newKey).not.toBe(currentQuote.pdfStorageKey)
    expect(mocks.deleteObject).toHaveBeenCalledExactlyOnceWith(newKey)
  })

  it('leaves both PDFs intact if the database commit acknowledgement is lost', async () => {
    mocks.selectRows.mockReturnValueOnce([{ ...currentQuote, expiresAt: new Date(Date.now() + 60_000) }])
    mocks.db.transaction.mockImplementationOnce(async (callback: (tx: unknown) => unknown) => {
      await callback(mocks.db)
      throw new Error('Connection lost after commit')
    })

    await expect(createTrackedQuote({ jobUuid: 'job-1', refresh: true })).rejects.toThrow('Connection lost after commit')
    expect(mocks.put).toHaveBeenCalledTimes(1)
    expect(mocks.deleteObject).not.toHaveBeenCalled()
  })

  it('upserts a quote-only ServiceM8 company as a client before writing the tracked quote', async () => {
    await createTrackedQuote({ jobUuid: 'job-1' })

    expect(mocks.resolveClient).toHaveBeenCalledWith(
      mocks.db,
      {
        servicem8CompanyUuid: 'company-1',
        clientName: 'Acme Ltd',
        companyName: 'Acme Ltd',
        servicem8SourceSnapshot: expect.objectContaining({
          source: 'quote-tracker',
          jobUuid: 'job-1',
          companyUuid: 'company-1',
          clientName: 'Acme Ltd',
          jobAddress: '12 Glass St',
          quoteValue: '1234.50',
        }),
      },
    )
    expect(mocks.insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        servicem8Uuid: 'job-1',
        clientId: 'client-1',
        servicem8CompanyUuid: 'company-1',
        clientName: 'Acme Ltd',
      }),
    )
  })
})
