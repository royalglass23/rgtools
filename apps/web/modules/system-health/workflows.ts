export const WORKFLOWS = {
  'cost-calculator': {
    label: 'Cost Calculator',
    operations: {
      page: { label: 'Public calculator page', stages: { 'calculator-page': 'Read calculator page' }, success: 'calculator-page' },
      pricing: { label: 'Published pricing', stages: { 'pricing-read': 'Read active pricing' }, success: 'pricing-read' },
      lead: {
        label: 'Enquiry save',
        stages: { 'lead-map': 'Prepare enquiry', 'lead-lookup': 'Check existing enquiry', 'lead-save': 'Save enquiry' },
        success: 'lead-save',
      },
      servicem8: {
        label: 'ServiceM8 handoff',
        stages: { 'servicem8-schedule': 'Schedule ServiceM8 delivery', 'servicem8-handoff': 'Deliver to ServiceM8' },
        success: 'servicem8-handoff',
      },
      email: {
        label: 'Estimate email',
        stages: { 'email-schedule': 'Schedule estimate email', 'email-config': 'Check estimate email configuration', 'estimate-email': 'Submit estimate to email provider' },
        success: 'estimate-email',
      },
    },
  },
  cloudflare: {
    label: 'Cloudflare',
    operations: {
      viewer: { label: 'Quote viewer endpoint', stages: { 'viewer-http': 'Read quote viewer endpoint' }, success: 'viewer-http' },
      tracker: { label: 'Quote tracker endpoint', stages: { 'tracker-http': 'Check tracker preflight' }, success: 'tracker-http' },
      storage: {
        label: 'R2 quote storage',
        stages: { 'r2-config': 'Read R2 configuration', 'r2-access': 'Authorize R2 metadata read', 'r2-bucket': 'Read R2 bucket metadata' },
        success: 'r2-bucket',
      },
    },
  },
  neon: {
    label: 'Neon',
    operations: {
      database: { label: 'RGTools database connection', stages: { 'neon-query': 'Run a read-only database query' }, success: 'neon-query' },
    },
  },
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
