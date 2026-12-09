// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import SystemHealthPage from './page'

vi.mock('@/modules/system-health/access', () => ({ requireSystemHealthAdmin: vi.fn() }))
vi.mock('@/modules/system-health/actions', () => ({
  checkHealthDependencies: vi.fn(),
  recordHealthIssue: vi.fn(),
  resolveHealthIssue: vi.fn(),
}))
vi.mock('@/modules/system-health/dependency-checks', () => ({ dependencyChecksAvailable: () => false }))
vi.mock('@/modules/system-health/issues', () => ({ readIssues: vi.fn() }))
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
  expect(html).toContain('Independent monitoring')
  expect(html).toContain('Recent monitoring incidents')
  expect(html).toContain('Recovered · Run a read-only Neon query')
  expect(html).toContain('Failed · Run a read-only Neon query')
  expect(html).toContain(`dateTime="${recoveredAt}"`)
  expect(html).toContain(`dateTime="${failedAt}"`)
  expect(html).not.toContain('fictional-status-token-')
})
