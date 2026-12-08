import { db } from '@/lib/db'
import { errorLog } from '@rgtools/db/schema'
import { eventStage, isRunId, type Outcome, type Workflow } from './workflows'

const WRITE_BUDGET_MS = 1_000

export async function recordWorkflowEvent(event: {
  workflow: Workflow
  stage: string
  outcome: Outcome
  runId: string
}): Promise<void> {
  const stage = eventStage(event.workflow, event.stage, event.outcome)
  if (!stage || !isRunId(event.runId)) return
  // Work Orders success is already persisted atomically by the publisher.
  if (event.workflow === 'work-orders-publication' && event.outcome === 'succeeded') return

  const payload = {
    source: stage.source,
    level: event.outcome === 'failed' ? 'error' : 'info',
    message: stage.label,
    requestId: event.runId.toLowerCase(),
    metadata: { stage: event.stage },
  }

  if (event.outcome === 'failed') console.error(JSON.stringify(payload))
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const written = await Promise.race([
      db.insert(errorLog).values(payload).then(() => true, () => false),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), WRITE_BUDGET_MS) }),
    ])
    if (written) return
  } catch {
    // An unavailable telemetry sink must leave the workflow response usable.
  } finally {
    clearTimeout(timer)
  }
  console.error(JSON.stringify({ ...payload, source: 'system-health.write', workflow: stage.source }))
}
