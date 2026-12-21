// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { getSystemHealth } from '@/modules/system-health/queries'
import { buildTimeline } from '@/modules/system-health/health'
import { operations } from '@/modules/system-health/workflows'
import SystemHealthPage from './page'

vi.mock('@/modules/system-health/manual-checks', () => ({ readManualChecks: vi.fn().mockResolvedValue([]) }))
vi.mock('@/modules/system-health/access', () => ({ requireSystemHealthAdmin: vi.fn() }))
vi.mock('@/modules/system-health/actions', () => ({
  checkHealthDependencies: vi.fn(),
  checkSystemsNow: vi.fn(),
  recordHealthIssue: vi.fn(),
  resolveHealthIssue: vi.fn(),
}))
vi.mock('@/modules/system-health/dependency-checks', () => ({ dependencyChecksAvailable: () => false }))
vi.mock('@/modules/system-health/issues', () => ({ readIssues: vi.fn().mockRejectedValue(new Error('Fixture issue list unavailable')) }))
vi.mock('@/modules/system-health/queries', () => ({
  getSystemHealth: vi.fn().mockRejectedValue(new Error('Fixture database unavailable')),
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('renders independent failure and recovery history when the application database is unavailable', async () => {
  const recoveredAt = new Date().toISOString()
  const failedAt = new Date(Date.now() - 60_000).toISOString()
  vi.stubEnv('SYSTEM_HEALTH_MONITOR_URL', 'https://rg-system-health.example.workers.dev')
  vi.stubEnv('SYSTEM_HEALTH_MONITOR_TOKEN', 'fictional-status-token-'.repeat(3))
  const fetchStatus = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    lastCompletedAt: recoveredAt,
    checks: [{ id: 'neon', stage: 'neon-query', status: 'healthy', checkedAt: recoveredAt, lastSuccessAt: recoveredAt, recoveredAt }],
    recentEvents: [
      { id: 'neon', stage: 'neon-query', kind: 'recovered', at: recoveredAt },
      { id: 'neon', stage: 'neon-query', kind: 'failed', at: failedAt },
    ],
  }))
  vi.stubGlobal('fetch', fetchStatus)

  const html = renderToStaticMarkup(await SystemHealthPage({ searchParams: Promise.resolve({}) }))

  expect(fetchStatus).toHaveBeenCalledExactlyOnceWith(new URL('https://rg-system-health.example.workers.dev/status'), expect.objectContaining({ method: 'GET' }))
  expect(html).toContain('Needs attention')
  expect(html).toContain('Recently recovered')
  expect(html.indexOf('Needs attention')).toBeLessThan(html.indexOf('id="system-neon"'))
  expect(html).toContain('Neon recent incidents')
  expect(html).toContain('Recovered · Run a read-only Neon query')
  expect(html).toContain('Failed · Run a read-only Neon query')
  expect(html).toContain(`dateTime="${recoveredAt}"`)
  expect(html).toContain(`dateTime="${failedAt}"`)
  expect(html).not.toContain('fictional-status-token-')
})

it('links attention to one system row and keeps the two Quote Tracker surfaces separate', async () => {
  const checkedAt = new Date()
  const earlier = new Date(checkedAt.getTime() - 60_000)
  const runId = '23232323-abab-4949-baba-232323232323'
  const checks = operations.map((operation) => {
    const evidence = { ...operation, latestRun: undefined, lastChecked: undefined, lastSuccess: undefined }
    if (operation.source === 'system-health.cost-calculator.page') {
      return { ...evidence, status: 'Reachable' as const, detail: 'Older manual result', lastChecked: earlier, lastSuccess: earlier, latestRun: runId }
    }
    if (operation.source === 'system-health.cost-calculator.pricing') {
      return { ...evidence, status: 'Healthy' as const, detail: 'Newer manual result', lastChecked: checkedAt, lastSuccess: checkedAt }
    }
    if (operation.source === 'system-health.quote-tracker-servicem8.launch') {
      return { ...evidence, status: 'Failing' as const, detail: 'Resolve add-on access', lastChecked: checkedAt }
    }
    if (operation.workflow === 'quote-tracker-web') {
      return { ...evidence, status: 'Healthy' as const, detail: 'Read web data', lastChecked: checkedAt }
    }
    return { ...evidence, status: 'Unknown' as const, detail: 'Waiting for evidence' }
  })
  const workflowRecoveries = buildTimeline([{
    id: 'recovered-publication', source: 'system-health.work-orders-publication.publication',
    workflow: 'work-orders-publication', operation: 'Kanban publication', stage: 'Publication available',
    outcome: 'succeeded', runId, time: checkedAt, precededByFailure: true,
  }])
  vi.mocked(getSystemHealth).mockResolvedValueOnce({
    checks, nativeConfiguration: 'Configured', timeline: [], recentRecoveries: workflowRecoveries, changes: [],
  })
  vi.stubEnv('SYSTEM_HEALTH_MONITOR_URL', 'https://rg-system-health.example.workers.dev')
  vi.stubEnv('SYSTEM_HEALTH_MONITOR_TOKEN', 'fictional-status-token-'.repeat(3))
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    lastCompletedAt: checkedAt.toISOString(),
    checks: [
      { id: 'calculator', stage: 'calculator-page', status: 'failing', checkedAt: checkedAt.toISOString() },
      { id: 'pricing', stage: 'pricing-read', status: 'failing', checkedAt: earlier.toISOString(), incidentSince: earlier.toISOString() },
    ],
    recentEvents: [],
  })))

  const html = renderToStaticMarkup(await SystemHealthPage({
    searchParams: Promise.resolve({ system: 'quote-tracker', run: runId }),
  }))
  const attention = html.slice(html.indexOf('aria-label="Needs attention"'), html.indexOf('aria-label="Systems"'))
  const calculator = html.slice(html.indexOf('id="system-cost-calculator"'), html.indexOf('id="system-work-orders"'))

  expect(attention).toContain('Cost Calculator · Public calculator page')
  expect(attention).toContain('Cost Calculator · Published pricing')
  expect(calculator).toContain('Manual check · Healthy')
  expect(attention).toContain('Quote Tracker · ServiceM8 · Shared add-on launch')
  expect(attention).toContain('?system=quote-tracker#system-quote-tracker')
  expect(attention).not.toContain('Older manual result')
  expect(calculator).toContain('Manual check · Reachable')
  expect(html.match(/id="system-quote-tracker"/g)).toHaveLength(1)
  expect(html).toContain('id="system-quote-tracker" open=""')
  expect(html).toContain('aria-label="ServiceM8 checks"')
  expect(html).toContain('aria-label="RGTools Quote Tracker checks"')
  expect(html).toContain('id="workflow-timeline"')
  expect(html).toContain('Work Orders · Publication available')
  expect(html).toContain('Reported issues are unavailable')
})

it('shows the automatic ServiceM8 callback failure and recovery without clearing a signed launch incident', async () => {
  const failedAt = new Date(Date.now() - 60_000).toISOString()
  const recoveredAt = new Date().toISOString()
  const signedLaunch = operations.find(({ source }) => source === 'system-health.quote-tracker-servicem8.launch')!
  vi.mocked(getSystemHealth).mockResolvedValue({
    nativeConfiguration: 'Configured',
    checks: [{
      ...signedLaunch, status: 'Failing', detail: 'Create add-on session', lastChecked: new Date(failedAt), lastSuccess: undefined,
      latestRun: 'abcd0000-0000-4000-8000-000000000001',
    }],
    timeline: [], recentRecoveries: [], changes: [],
  })
  vi.stubEnv('SYSTEM_HEALTH_MONITOR_URL', 'https://rg-system-health.example.workers.dev')
  vi.stubEnv('SYSTEM_HEALTH_MONITOR_TOKEN', 'fictional-status-token-'.repeat(3))
  const callback = (status: 'failing' | 'healthy') => {
    const recovered = status === 'healthy'
    const at = recovered ? recoveredAt : failedAt
    return Response.json({
      lastCompletedAt: at,
      checks: [{
        id: 'servicem8-launch', status, stage: 'servicem8-callback', checkedAt: at,
        incidentSince: recovered ? null : failedAt, recoveredAt: recovered ? recoveredAt : null,
      }],
      recentEvents: [
        ...(recovered ? [{ id: 'servicem8-launch', kind: 'recovered', stage: 'servicem8-callback', at: recoveredAt }] : []),
        { id: 'servicem8-launch', kind: 'failed', stage: 'servicem8-callback', at: failedAt },
      ],
    })
  }
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(callback('failing'))
    .mockResolvedValueOnce(callback('healthy'))
  vi.stubGlobal('fetch', request)
  const renderPage = async () => renderToStaticMarkup(await SystemHealthPage({
    searchParams: Promise.resolve({ system: 'quote-tracker' }),
  }))
  const attention = (html: string) => html.slice(html.indexOf('aria-label="Needs attention"'), html.indexOf('aria-label="Systems"'))

  const failed = await renderPage()
  expect(attention(failed)).toContain('Quote Tracker · ServiceM8 · Add-on launch preflight')
  expect(attention(failed)).toContain('Check the ServiceM8 launch callback')
  const recovered = await renderPage()
  expect(attention(recovered)).not.toContain('Add-on launch preflight')
  expect(attention(recovered)).toContain('Quote Tracker · ServiceM8 · Shared add-on launch')
  expect(attention(recovered)).toContain('Create add-on session')
  expect(recovered).toContain('Quote Tracker · ServiceM8 · Check the ServiceM8 launch callback')
  expect(recovered).toContain(`dateTime="${recoveredAt}"`)
  expect(request.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
  vi.mocked(getSystemHealth).mockReset()
})
