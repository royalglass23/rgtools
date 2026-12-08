export const WORKFLOWS = {
  'work-orders-publication': {
    label: 'Work Orders',
    operations: {
      publication: {
        label: 'Kanban publication',
        stages: { validate: 'Validate publication', store: 'Store publication', accept: 'Accept publication', published: 'Publication available' },
        success: 'published',
      },
    },
  },
  'quote-tracker-servicem8': {
    label: 'Quote Tracker · ServiceM8',
    operations: {
      launch: {
        label: 'Shared add-on launch',
        stages: { 'launch-access': 'Resolve add-on access', 'launch-session': 'Create add-on session', 'launch-render': 'Render add-on home' },
        success: 'launch-render',
      },
      overview: {
        label: 'Overview',
        stages: { 'overview-access': 'Check overview access', 'overview-data': 'Load overview data', 'overview-render': 'Render overview' },
        success: 'overview-render',
      },
      list: {
        label: 'Quote list',
        stages: { 'list-access': 'Check list access', 'list-data': 'Load quote list', 'list-render': 'Render quote list' },
        success: 'list-render',
      },
      detail: {
        label: 'Quote detail',
        stages: { 'detail-access': 'Check detail access', 'detail-data': 'Load quote detail', 'detail-render': 'Render quote detail' },
        success: 'detail-render',
      },
    },
  },
  'quote-tracker-web': {
    label: 'Quote Tracker · RGTools',
    operations: {
      overview: { label: 'Overview', stages: { 'overview-data': 'Load overview data' }, success: 'overview-data' },
      list: { label: 'Quote list', stages: { 'list-data': 'Load quote list' }, success: 'list-data' },
      detail: { label: 'Quote detail', stages: { 'detail-data': 'Load quote detail' }, success: 'detail-data' },
    },
  },
} as const

export type Workflow = keyof typeof WORKFLOWS
export type Outcome = 'failed' | 'succeeded'

export function isWorkflow(value: unknown): value is Workflow {
  return typeof value === 'string' && Object.hasOwn(WORKFLOWS, value)
}

export function isRunId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
}

export const operations = Object.entries(WORKFLOWS).flatMap(([workflow, definition]) =>
  Object.entries(definition.operations).map(([operation, config]) => ({
    workflow: workflow as Workflow,
    source: `system-health.${workflow}.${operation}`,
    label: config.label,
    stages: config.stages as Readonly<Record<string, string>>,
    success: config.success,
  })),
)

export function eventStage(workflow: Workflow, stage: string, outcome: Outcome) {
  const operation = operations.find((item) => item.workflow === workflow && Object.hasOwn(item.stages, stage))
  if (!operation || (outcome === 'succeeded' && stage !== operation.success)) return null
  return { source: operation.source, label: operation.stages[stage] }
}
