// @vitest-environment node
import { isValidElement } from 'react'
import { expect, it, vi } from 'vitest'
import TrackedQuoteOverviewPage from '@/app/(dashboard)/dashboard/quotes/page'
import { QUOTE_PROGRESS_GROUPS } from '../quote-progress'

const { requireModule, getTrackedQuoteOverview, recordWorkflowEvent } = vi.hoisted(() => ({
  requireModule: vi.fn(),
  getTrackedQuoteOverview: vi.fn(),
  recordWorkflowEvent: vi.fn(),
}))
vi.mock('@/lib/guard', () => ({ requireModule }))
vi.mock('@/modules/quote-tracker/overview-queries', () => ({ getTrackedQuoteOverview }))
vi.mock('@/modules/system-health/events', () => ({ recordWorkflowEvent }))

it('reports RGTools overview availability independently of ServiceM8', async () => {
  const emptyPage = { rows: [], total: 0, page: 1, size: 5, pageCount: 1, offset: 0 }
  getTrackedQuoteOverview.mockRejectedValueOnce(new Error('private web query details')).mockResolvedValueOnce({
    asOf: new Date('2026-12-09T00:00Z'), activity: emptyPage, attention: emptyPage,
    progress: QUOTE_PROGRESS_GROUPS.map(({ id }) => ({ id, count: 0, totalValue: '0' })),
    snapshot: { totalValue: '0', activeLinks: 0, hotCount: 0, warmCount: 0, coldCount: 0, unopenedAfterThreeDays: 0, forwardingCount: 0, viewedCount: 0 },
  })
  const loadPage = () => TrackedQuoteOverviewPage({ searchParams: Promise.resolve({}) })

  requireModule.mockRejectedValueOnce(new Error('denied'))
  await expect(loadPage()).rejects.toThrow('denied')
  expect(recordWorkflowEvent).not.toHaveBeenCalled()
  await expect(loadPage()).rejects.toThrow('private web query details')
  expect(isValidElement(await loadPage())).toBe(true)
  expect(recordWorkflowEvent.mock.calls).toEqual([
    [{ workflow: 'quote-tracker-web', stage: 'overview-data', outcome: 'failed', runId: expect.any(String) }],
    [{ workflow: 'quote-tracker-web', stage: 'overview-data', outcome: 'succeeded', runId: expect.any(String) }],
  ])
})
