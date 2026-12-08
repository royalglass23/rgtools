import { eventStage, isRunId, operations, type Outcome } from './workflows'

export type StoredEvent = {
  id: string
  source: string
  level: string
  requestId: string | null
  stage: string | null
  createdAt: Date
  precededByFailure?: boolean
}

export function readEvent(row: StoredEvent) {
  const operation = operations.find(({ source }) => source === row.source)
  if (!operation || !row.stage || !isRunId(row.requestId)) return null
  const outcome: Outcome | null = row.level === 'error' ? 'failed' : row.level === 'info' ? 'succeeded' : null
  const stage = outcome && eventStage(operation.workflow, row.stage, outcome)
  if (!outcome || !stage || stage.source !== row.source) return null
  return {
    id: row.id,
    source: row.source,
    workflow: operation.workflow,
    operation: operation.label,
    stage: stage.label,
    outcome,
    runId: row.requestId,
    time: row.createdAt,
    precededByFailure: row.precededByFailure,
  }
}

export type HealthEvent = NonNullable<ReturnType<typeof readEvent>>

export function describeHealth(
  latest: HealthEvent | undefined,
  lastSuccess: Date | undefined,
  options: { paused?: boolean; staleAfterMs?: number; staleDetail?: string; reachableOnly?: boolean; now: Date },
) {
  if (options.paused) return { status: 'Paused', detail: 'Monitoring is marked paused.' } as const
  if (latest?.outcome === 'failed') return { status: 'Failing', detail: latest.stage } as const
  if (!lastSuccess) return { status: 'Unknown', detail: 'Waiting for the first observed run.' } as const
  if (options.staleAfterMs && options.now.getTime() - lastSuccess.getTime() > options.staleAfterMs) {
    return { status: 'Stale', detail: options.staleDetail ?? 'The last successful publication exceeded the configured interval.' } as const
  }
  return { status: options.reachableOnly ? 'Reachable' : 'Healthy', detail: latest?.stage ?? 'Last usable publication' } as const
}

// Input is newest first. Runs on other operations cannot clear this operation's failure.
export function buildTimeline(events: HealthEvent[]) {
  const timelines = new Map<string, HealthEvent[]>()
  for (const event of events) {
    const matching = timelines.get(event.source) ?? []
    matching.push(event)
    timelines.set(event.source, matching)
  }

  const timeline = []
  for (const matching of timelines.values()) {
    for (let index = 0; index < matching.length;) {
      const event = matching[index]
      let end = index + 1
      if (event.outcome === 'failed') {
        while (matching[end]?.outcome === 'failed' && matching[end].stage === event.stage) end++
      }
      timeline.push({
        ...event,
        status: event.outcome === 'failed' ? 'Failed'
          : (event.precededByFailure ?? matching[end]?.outcome === 'failed') ? 'Recovered' : 'Succeeded',
        count: end - index,
        firstSeen: matching[end - 1].time,
        runIds: [...new Set(matching.slice(index, end).map((row) => row.runId))],
      })
      index = end
    }
  }
  return timeline.sort((left, right) => right.time.getTime() - left.time.getTime())
}
