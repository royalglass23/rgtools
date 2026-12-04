// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderOpsScreen } from '../html'
import { parseOpsSubmission } from '../forms'
import type { OpsScreen } from '../contracts'

const context = { session: 'signed-session', actionUrl: 'https://www.rgtools.co.nz/api/ops-dashboard/view', reviewerName: 'Fictional', canReviewLosses: true, canTrackQuotes: true, scriptNonce: 'fictional-nonce', sessionExpiresAt: 1900000000 }
const documentFor = (html: string) => new DOMParser().parseFromString(html, 'text/html')
const preview = { totalOpens: 2, uniqueSessions: 1, totalTimeMs: 60000, maxScrollDepth: 75, forwardingSuspected: false, interestScore: 42 }
const date = new Date('2026-12-03T00:00:00.000Z')
const overview: Extract<OpsScreen, {view: 'quote-tracker'}>['overview'] = {
  asOf: date, progress: [{ id: 'overdue', count: 1, totalValue: '2500' }],
  snapshot: { totalValue: '2500', activeLinks: 1, hotCount: 1, warmCount: 0, coldCount: 0, unopenedAfterThreeDays: 1, forwardingCount: 0, viewedCount: 1 },
  activity: { total: 6, page: 1, pageCount: 2, size: 5, offset: 0, rows: [] },
  attention: { total: 6, page: 2, pageCount: 2, size: 5, offset: 5, rows: [{
    id: '41200000-0000-4000-8000-000000000001', createdAt: date, outcome: null, clientName: '<img src=x onerror=alert(1)>', workOrderId: 'FICTIONAL', jobAddress: 'Example', statusTag: 'hot', totalOpens: 2, uniqueSessions: 1, totalTimeMs: 60000, maxScrollDepth: 75, uniqueDevices: 1, forwardingSuspected: false, lastOpenedAt: date, expiresAt: null, reasons: ['Opened more than once'], engagementPreview: preview,
  }] },
}
function submission(form: HTMLFormElement) {
  const fields = new FormData()
  for (const input of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select')) if (input.name) fields.append(input.name, input.value)
  return parseOpsSubmission(fields)
}

describe('native read-only Quote Tracker dashboard', () => {
  it('offers Quote Tracker only with its current permission and omits duplicate home headings', () => {
    const allowed = documentFor(renderOpsScreen({ view: 'home' }, context))
    expect([...allowed.querySelectorAll('main button')].map(button => button.textContent)).toEqual(['Work Orders', 'Loss Review', 'Quote Tracker'])
    expect(allowed.querySelector('header')).toBeNull()
    expect(allowed.querySelector('h1')).toBeNull()
    const denied = documentFor(renderOpsScreen({ view: 'home' }, { ...context, canTrackQuotes: false }))
    expect(denied.body.textContent).not.toContain('Quote Tracker')
  })
  it('renders owner metrics and escaped engagement with period-preserving POST drilldowns', () => {
    const doc = documentFor(renderOpsScreen({ view: 'quote-tracker', overview, navigation: { view: 'quote-tracker', trackedIn: '14', attentionPage: 2, activityPage: 1 } }, context))
    expect(doc.querySelector('h1')?.textContent).toBe('Quote Tracker')
    expect(doc.body.textContent).toContain('Total value')
    expect(doc.body.textContent).toContain('$2,500.00')
    expect(doc.body.textContent).toContain('42/100')
    expect(doc.querySelectorAll('.metric-grid .metric-button')).toHaveLength(8)
    expect(doc.querySelector('.quote-progress .progress-count')).not.toBeNull()
    expect(doc.querySelector('.quote-rows .engagement-details')?.hasAttribute('open')).toBe(false)
    expect(doc.querySelector('.engagement-details summary')?.textContent).toBe('Engagement details')
    expect(doc.querySelector('img')).toBeNull()
    expect(doc.querySelectorAll('a')).toHaveLength(0)
    const detail = [...doc.forms].find(form => form.querySelector('input[name=view][value=quote-detail]'))!
    expect(submission(detail).command).toMatchObject({ kind: 'navigate', navigation: { view: 'quote-detail', trackedIn: '14', attentionPage: 2, quoteFrom: 'quote-tracker' } })
    const activityNext = [...doc.querySelectorAll('nav[aria-label="Recent activity pages"] form')].find(form => form.querySelector('button')?.textContent === 'Next') as HTMLFormElement
    expect(submission(activityNext).command).toMatchObject({ navigation: { attentionPage: 2, activityPage: 2, trackedIn: '14' } })
    const activitySize = doc.querySelector<HTMLSelectElement>('.page-meta select[name=activitySize]')!
    activitySize.value = '10'
    expect(submission(activitySize.form!).command).toMatchObject({ navigation: { attentionPage: 2, activityPage: 1, activitySize: 10, trackedIn: '14' } })
    for (const form of doc.forms) expect(() => submission(form)).not.toThrow()
  })
  it('keeps list filters and shows a read-only empty state without tracked-link actions', () => {
    const doc = documentFor(renderOpsScreen({ view: 'quote-list', result: { rows: [], total: 0, pageCount: 1, kpis: { coldCount: 0, hotCount: 0, warmCount: 0, deadCount: 0, forwardingCount: 0, totalValue: '0', averageScore: 0 } }, navigation: { view: 'quote-list', trackedIn: '7', quoteStatus: 'hot', quoteOutcome: 'open', page: 1 } }, context))
    expect(doc.body.textContent).toContain('No matching tracked quotes.')
    expect(doc.querySelector<HTMLSelectElement>('select[name=quoteStatus]')?.value).toBe('hot')
    expect(doc.querySelector<HTMLSelectElement>('select[name=trackedIn]')?.value).toBe('7')
    const pageSize = doc.querySelector<HTMLSelectElement>('.table-scroll ~ .page-footer .page-meta select[name=pageSize]')!
    pageSize.value = '20'
    expect(submission(pageSize.form!).command).toMatchObject({ navigation: { page: 1, pageSize: 20, quoteStatus: 'hot', trackedIn: '7' } })
    for (const form of doc.forms) expect(() => submission(form)).not.toThrow()
    expect([...doc.querySelectorAll('input[name=command]')].every(input => input.getAttribute('value') === 'navigate')).toBe(true)
  })
  it('escapes detail source text, omits tracked tokens and preserves either return context', () => {
    const detail: Extract<OpsScreen, { view: 'quote-detail' }>['detail'] = {
      quote: { id: '41200000-0000-4000-8000-000000000001', servicem8Uuid: 'fictional-job', servicem8CompanyUuid: null, clientId: null, token: 'must-not-be-rendered', clientName: '<script>attack</script>', companyName: null, jobDescription: '<img onerror=attack>', jobAddress: null, quoteValue: '2500', pdfStorageKey: 'private/key', shortCode: 'private-code', expiresAt: null, emailGateEnabled: false, ownerUserId: null, pipelineStage: 'quote_sent', outcome: null, workOrderId: 'FICTIONAL', convertedAt: null, closedAt: null, statusTag: 'hot', clientType: null, aiScore: 42, aiConfidence: null, aiComplexity: null, internalNotes: '<iframe src=evil>', sentAt: null, openedNotifiedAt: null, highIntentNotifiedAt: null, archivedAt: null, createdAt: date, updatedAt: date },
      engagement: { id: '41200000-0000-4000-8000-000000000002', quoteId: '41200000-0000-4000-8000-000000000001', totalOpens: 0, totalTimeMs: 0, maxScrollDepth: 0, maxPageNumber: 0, uniqueSessions: 0, uniqueDevices: 0, forwardingSuspected: false, lastOpenedAt: null, updatedAt: date }, events: [], overrides: [], viewerSessions: [], recipients: [], gatedEmailAnalytics: [], notifiedViewers: [], aiGuidance: { conversationSnapshot: null, aiSuggestion: null, generationFailure: null },
    }
    for (const quoteFrom of ['quote-list', 'quote-tracker'] as const) {
      const doc = documentFor(renderOpsScreen({ view: 'quote-detail', detail, navigation: { view: 'quote-detail', quoteId: detail.quote.id, quoteFrom, trackedIn: '14', attentionPage: 2, q: 'saved search', quoteStatus: 'hot', page: 3 } }, context))
      expect(doc.querySelector('h1')?.textContent).toBe('<script>attack</script>')
      expect(doc.querySelector('img,iframe,a')).toBeNull()
      expect(doc.body.textContent).not.toContain('must-not-be-rendered')
      expect(doc.body.textContent).not.toContain('private/key')
      const back = [...doc.forms].find(form => form.querySelector('button')?.textContent === 'Back to quotes')!
      expect(submission(back).command).toMatchObject({ navigation: { view: quoteFrom, trackedIn: '14', ...(quoteFrom === 'quote-list' ? { q: 'saved search', quoteStatus: 'hot', page: 3 } : { attentionPage: 2 }) } })
    }
  })
})
