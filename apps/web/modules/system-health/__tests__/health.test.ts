import { describe, expect, it } from 'vitest'
import { buildTimeline, describeHealth, readEvent } from '../health'

const ref = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const time = (n: number) => new Date(Date.UTC(2026, 11, 9, 0, n))
const event = (n: number, source: string, stage: string, level: string) => readEvent({
  id: ref(n), requestId: ref(n), source: `system-health.${source}`, stage, level, createdAt: time(n),
})!

describe('workflow health', () => {
  it('keeps Work Orders failure evidence and groups repeats followed by a recovery', () => {
    const first = event(1, 'work-orders-publication.publication', 'store', 'error')
    const repeated = event(2, 'work-orders-publication.publication', 'store', 'error')
    const recovered = event(3, 'work-orders-publication.publication', 'published', 'info')

    expect(describeHealth(repeated, undefined, { now: time(2) })).toEqual({ status: 'Failing', detail: 'Store publication' })
    expect(describeHealth(recovered, time(3), { now: time(3) }).status).toBe('Healthy')
    expect(buildTimeline([recovered, repeated, first])).toMatchObject([
      { status: 'Recovered', time: time(3), runId: ref(3), stage: 'Publication available' },
      { status: 'Failed', count: 2, firstSeen: time(1), time: time(2), runIds: [ref(2), ref(1)] },
    ])
  })

  it('keeps embedded and web Quote Tracker status independent by operation', () => {
    const failed = event(1, 'quote-tracker-servicem8.overview', 'overview-data', 'error')
    const web = event(2, 'quote-tracker-web.overview', 'overview-data', 'info')
    const embeddedList = event(3, 'quote-tracker-servicem8.list', 'list-render', 'info')
    const recovery = event(4, 'quote-tracker-servicem8.overview', 'overview-render', 'info')
    expect(buildTimeline([embeddedList, web, failed]).map((row) => row.status)).toEqual(['Succeeded', 'Succeeded', 'Failed'])
    expect(buildTimeline([recovery, embeddedList, web, failed])[0]).toMatchObject({
      status: 'Recovered', workflow: 'quote-tracker-servicem8', stage: 'Render overview', time: time(4),
    })
  })

  it('uses the true predecessor when a run filter hides other requests', () => {
    const failed = event(1, 'quote-tracker-servicem8.overview', 'overview-data', 'error')
    const success = event(2, 'quote-tracker-servicem8.overview', 'overview-render', 'info')
    expect(buildTimeline([{ ...success, precededByFailure: true }])[0].status).toBe('Recovered')
    expect(buildTimeline([{ ...success, precededByFailure: false }, failed])[0].status).toBe('Succeeded')
  })

  it('distinguishes a stale publication, a paused workflow and no evidence', () => {
    expect(describeHealth(undefined, undefined, { now: time(2) }).status).toBe('Unknown')
    expect(describeHealth(undefined, time(1), { now: time(3), staleAfterMs: 60_000 }).status).toBe('Stale')
    expect(describeHealth(undefined, time(1), { now: time(3), staleAfterMs: 60_000, paused: true }).status).toBe('Paused')
  })

  it('does not show unknown stages, a stage for a different operation or untrusted run references', () => {
    expect(event(1, 'quote-tracker-servicem8.list', 'overview-data', 'error')).toBeNull()
    expect(event(1, 'quote-tracker-servicem8.list', 'raw detail', 'error')).toBeNull()
    expect(event(1, 'work-orders-publication.publication', 'accept', 'info')).toBeNull()
    expect(readEvent({ ...event(1, 'work-orders-publication.publication', 'store', 'error'), level: 'error',
      createdAt: time(1), stage: 'store', requestId: 'customer-data' })).toBeNull()
  })
})
