// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ db: {} }))

import { runDependencyChecks } from '../dependency-checks'
import type { recordWorkflowEvent } from '../events'
import { buildTimeline, describeHealth, readEvent } from '../health'
import { eventStage } from '../workflows'

function fixture() {
  const trackerOrigin = 'https://quotes.royalglass.co.nz'
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    if (url === 'https://royalglass.co.nz/') {
      expect(options?.method).toBeUndefined()
      return new Response('<h1>Estimate my glass project</h1>')
    }
    if (url === 'https://quotes.royalglass.co.nz/privacy') return new Response('Privacy')
    expect(url).toBe('https://track.royalglass.co.nz/track')
    expect(options).toMatchObject({
      method: 'OPTIONS', redirect: 'error',
      headers: { 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
    })
    return new Response(null, { status: 204, headers: {
      'access-control-allow-origin': trackerOrigin,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'Content-Type',
    } })
  })
  const storage = vi.fn<(signal: AbortSignal) => Promise<boolean>>().mockResolvedValue(true)
  const database = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const pricing = vi.fn().mockResolvedValue({ config: { test: true } })
  const write = vi.fn<typeof recordWorkflowEvent>().mockResolvedValue(undefined)
  return { fetch, storage, database, pricing, write }
}

describe('read-only dependency evidence', () => {
  it('keeps Cloudflare reachability green through R2 and Neon failures and shows recovery per check', async () => {
    const deps = fixture()
    deps.storage.mockRejectedValueOnce({ $metadata: { httpStatusCode: 403 }, message: 'fixture storage details' })
    deps.database.mockRejectedValueOnce(new Error('fixture database details'))
    const failedRun = await runDependencyChecks(deps)
    const recoveredRun = await runDependencyChecks(deps)
    expect(recoveredRun).not.toBe(failedRun)

    const observed = deps.write.mock.calls.map(([event], index) => readEvent({
      id: String(index),
      source: eventStage(event.workflow, event.stage, event.outcome)!.source,
      stage: event.stage,
      level: event.outcome === 'succeeded' ? 'info' : 'error',
      requestId: event.runId,
      createdAt: new Date(Date.UTC(2026, 11, 9, 0, index)),
    })!).reverse()
    const timeline = buildTimeline(observed)
    expect(timeline.filter((event) => event.runId === failedRun && event.status === 'Failed').map(({ stage }) => stage).sort())
      .toEqual(['Authorize R2 metadata read', 'Run a read-only database query'])
    expect(timeline.filter((event) => event.runId === recoveredRun && event.status === 'Recovered').map(({ operation }) => operation).sort())
      .toEqual(['R2 quote storage', 'RGTools database connection'])
    const tracker = timeline.find((event) => event.runId === failedRun && event.operation === 'Quote tracker endpoint')!
    expect(describeHealth(tracker, tracker.time, { now: tracker.time, reachableOnly: true }).status).toBe('Reachable')
    expect(JSON.stringify(deps.write.mock.calls)).not.toContain('fixture database details')
    expect(JSON.stringify(deps.write.mock.calls)).not.toContain('fixture storage details')
  })

  it('withholds storage evidence when R2 is unused and fails empty pricing independently', async () => {
    const deps = fixture()
    deps.storage.mockResolvedValue(false)
    deps.pricing.mockResolvedValue({ config: {} })
    const runId = await runDependencyChecks(deps)
    expect(deps.write).not.toHaveBeenCalledWith(expect.objectContaining({ stage: 'r2-bucket' }))
    expect(deps.write).toHaveBeenCalledWith({ workflow: 'cost-calculator', stage: 'pricing-read', outcome: 'failed', runId })
    expect(deps.write).toHaveBeenCalledWith({ workflow: 'neon', stage: 'neon-query', outcome: 'succeeded', runId })
  })

  it.each([
    ['GET, OPTIONS', 'content-type'],
    ['POST, OPTIONS', 'accept'],
  ])('shows tracker preflight failure for %s with %s, then sees recovery', async (methods, headers) => {
    const deps = fixture()
    const success = deps.fetch.getMockImplementation()!
    deps.fetch.mockImplementation(async (url, options) => url === 'https://track.royalglass.co.nz/track'
      ? new Response(null, { status: 204, headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': methods,
        'access-control-allow-headers': headers,
      } })
      : success(url, options))
    const failed = await runDependencyChecks(deps)
    deps.fetch.mockImplementation(success)
    const recovered = await runDependencyChecks(deps)
    expect(deps.write).toHaveBeenCalledWith({ workflow: 'cloudflare', stage: 'tracker-http', outcome: 'failed', runId: failed })
    expect(deps.write).toHaveBeenCalledWith({ workflow: 'cloudflare', stage: 'tracker-http', outcome: 'succeeded', runId: recovered })
  })
})
