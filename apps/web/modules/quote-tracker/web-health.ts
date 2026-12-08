import { randomUUID } from 'node:crypto'
import { recordWorkflowEvent } from '@/modules/system-health/events'

export async function readMonitoredWebQuote<T>(stage: 'overview-data' | 'list-data' | 'detail-data', load: () => Promise<T>): Promise<T> {
  const run = { workflow: 'quote-tracker-web' as const, runId: randomUUID(), stage }
  const value = await load().catch(async (error: unknown) => {
    await recordWorkflowEvent({ ...run, outcome: 'failed' })
    throw error
  })
  // A missing detail is a normal lookup result and does not prove the detail view recovered.
  if (value !== null) await recordWorkflowEvent({ ...run, outcome: 'succeeded' })
  return value
}
