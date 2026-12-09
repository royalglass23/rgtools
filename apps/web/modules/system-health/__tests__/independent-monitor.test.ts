// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { readIndependentMonitor } from '../independent-monitor'

const statusUrl = 'https://rg-system-health.example.workers.dev'
const token = 'fictional-token-'.repeat(3)
const env = { SYSTEM_HEALTH_MONITOR_URL: statusUrl, SYSTEM_HEALTH_MONITOR_TOKEN: token }
const now = Date.parse('2026-12-09T02:15:00.000Z')
const successfulAt = '2026-12-09T02:14:00.000Z'
const failedAt = '2026-12-09T02:10:00.000Z'

function snapshot() {
  return {
    lastCompletedAt: successfulAt,
    notificationIssue: true,
    checks: [
      { id: 'rgtools', status: 'failing', stage: 'rgtools-http', checkedAt: successfulAt, lastSuccessAt: failedAt, incidentSince: failedAt, recoveredAt: null },
      { id: 'neon', status: 'healthy', stage: 'neon-query', checkedAt: successfulAt, lastSuccessAt: successfulAt, incidentSince: null, recoveredAt: successfulAt },
    ],
    recentEvents: [
      { id: 'neon', kind: 'recovered', stage: 'neon-query', at: successfulAt },
      { id: 'rgtools', kind: 'failed', stage: 'rgtools-http', at: failedAt },
    ],
  }
}

describe('read-only independent monitor view', () => {
  it('reads authenticated independent evidence and preserves failure and recovery stages', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(snapshot()))
    const result = await readIndependentMonitor(env, request, now)

    expect(request).toHaveBeenCalledExactlyOnceWith(new URL(`${statusUrl}/status`), expect.objectContaining({
      method: 'GET', headers: { authorization: `Bearer ${token}` }, redirect: 'error', cache: 'no-store',
    }))
    expect(result).toMatchObject({
      state: 'current',
      notificationIssue: true,
      checks: [
        { id: 'rgtools', status: 'failing', stage: 'Load RGTools sign-in page', incidentSince: failedAt },
        { id: 'neon', status: 'healthy', stage: 'Run a read-only Neon query', recoveredAt: successfulAt },
      ],
      recentEvents: [{ id: 'neon', kind: 'recovered', at: successfulAt }, { id: 'rgtools', kind: 'failed', at: failedAt }],
    })
    expect(JSON.stringify(result)).not.toContain(token)
  })

  it('does not forward credentials to unrelated endpoints or paths', async () => {
    const request = vi.fn<typeof fetch>()
    for (const url of [
      'http://rg-system-health.example.workers.dev',
      'https://another-worker.example.workers.dev',
      `${statusUrl}/proxy`,
      `${statusUrl}?callback=example`,
    ]) {
      await expect(readIndependentMonitor({ ...env, SYSTEM_HEALTH_MONITOR_URL: url }, request, now))
        .resolves.toEqual({ state: 'misconfigured' })
    }
    expect(request).not.toHaveBeenCalled()
  })

  it('distinguishes missing credentials, an unavailable monitor, and stale evidence', async () => {
    const request = vi.fn<typeof fetch>()
    await expect(readIndependentMonitor({}, request, now)).resolves.toEqual({ state: 'unconfigured' })
    request.mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockRejectedValueOnce(new Error('private network details'))
      .mockResolvedValueOnce(Response.json(snapshot()))
      .mockResolvedValueOnce(Response.json(snapshot()))
    await expect(readIndependentMonitor(env, request, now)).resolves.toEqual({ state: 'misconfigured' })
    await expect(readIndependentMonitor(env, request, now)).resolves.toEqual({ state: 'unavailable' })
    await expect(readIndependentMonitor(env, request, now + 43 * 60 * 1_000)).resolves.toMatchObject({ state: 'current' })
    await expect(readIndependentMonitor(env, request, now + 45 * 60 * 1_000)).resolves.toMatchObject({ state: 'stale' })
  })

  it('does not display a raw upstream stage or stored payload', async () => {
    const value = snapshot()
    value.checks[0].stage = 'Fixture email and credential string'
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(value))
    const result = await readIndependentMonitor(env, request, now)
    expect(result).toMatchObject({ checks: [{ stage: 'Check stage unavailable' }, expect.anything()] })
    expect(JSON.stringify(result)).not.toContain('Fixture email')
  })
})
