import type { IndependentCheck, IndependentMonitor } from './independent-monitor'
import type { getSystemHealth } from './queries'
import type { Workflow } from './workflows'

export type SystemHealth = Awaited<ReturnType<typeof getSystemHealth>>

export const systems = {
  'cost-calculator': 'Cost Calculator',
  'work-orders': 'Work Orders',
  'quote-tracker': 'Quote Tracker',
  rgtools: 'RGTools',
  cloudflare: 'Cloudflare',
  neon: 'Neon',
} as const

export type SystemId = keyof typeof systems

const workflowGroups: Record<Workflow, { system: SystemId; surface?: string }> = {
  'cost-calculator': { system: 'cost-calculator' },
  'work-orders-publication': { system: 'work-orders' },
  'quote-tracker-servicem8': { system: 'quote-tracker', surface: 'ServiceM8' },
  'quote-tracker-web': { system: 'quote-tracker', surface: 'RGTools' },
  cloudflare: { system: 'cloudflare' },
  neon: { system: 'neon' },
}

const automaticChecks: Record<IndependentCheck['id'], { system: SystemId; operation?: string; label?: string; surface?: string }> = {
  rgtools: { system: 'rgtools', label: 'Website' },
  'servicem8-launch': { system: 'quote-tracker', surface: 'ServiceM8' },
  readiness: { system: 'rgtools', label: 'Application readiness' },
  calculator: { system: 'cost-calculator', operation: 'system-health.cost-calculator.page', label: 'Public calculator page' },
  pricing: { system: 'cost-calculator', operation: 'system-health.cost-calculator.pricing' },
  viewer: { system: 'cloudflare', operation: 'system-health.cloudflare.viewer', label: 'Quote viewer endpoint' },
  tracker: { system: 'cloudflare', operation: 'system-health.cloudflare.tracker', label: 'Quote tracker endpoint' },
  r2: { system: 'cloudflare', operation: 'system-health.cloudflare.storage', label: 'R2 quote storage' },
  neon: { system: 'neon', operation: 'system-health.neon.database', label: 'RGTools database connection' },
}

const manualOperations = new Set(Object.values(automaticChecks).flatMap(({ operation }) => operation ? [operation] : []))
const reachabilityChecks = new Set<IndependentCheck['id']>(['rgtools', 'servicem8-launch', 'calculator', 'viewer', 'tracker'])

type Status = Exclude<SystemHealth['checks'][number]['status'], 'Unknown'> | 'Unverified'
type Evidence = {
  source: 'Automatic check' | 'Manual check' | 'Workflow run'
  status: Status
  stage: string
  checkedAt?: Date
  lastSuccess?: Date
  incidentSince?: Date
  recoveredAt?: Date
  runId?: string
}
export type DashboardCheck = {
  id: string
  system: SystemId
  surface?: string
  label: string
  current: Evidence
  other?: Evidence
}

function asDate(value: string | null) {
  return value ? new Date(value) : undefined
}

export function dashboardChecks(health: SystemHealth | null, monitor: IndependentMonitor) {
  const checks = new Map<string, DashboardCheck>()
  for (const check of health?.checks ?? []) {
    checks.set(check.source, {
      ...workflowGroups[check.workflow],
      id: check.source,
      label: check.label,
      current: {
        source: manualOperations.has(check.source) ? 'Manual check' : 'Workflow run',
        status: check.status === 'Unknown' ? 'Unverified' : check.status,
        stage: check.detail,
        checkedAt: check.lastChecked,
        lastSuccess: check.lastSuccess,
        runId: check.latestRun,
      },
    })
  }

  if (!('checks' in monitor)) return [...checks.values()]
  for (const check of monitor.checks) {
    const config = automaticChecks[check.id]
    const id = config.operation ?? check.id
    const old = checks.get(id)
    const automatic: Evidence = {
      source: 'Automatic check',
      status: check.status === 'failing' || check.incidentSince ? 'Failing'
        : check.status === 'unverified' ? 'Unverified'
        : monitor.state === 'stale' ? 'Stale'
        : reachabilityChecks.has(check.id) ? 'Reachable' : 'Healthy',
      stage: check.stage,
      checkedAt: asDate(check.checkedAt),
      lastSuccess: asDate(check.lastSuccessAt),
      incidentSince: asDate(check.incidentSince),
      recoveredAt: asDate(check.recoveredAt),
    }
    const manual = old?.current
    const useManual = manual && !check.incidentSince && (
      (automatic.status === 'Unverified' && manual.status === 'Failing') ||
      (manual.status !== 'Unverified' && (manual.checkedAt?.getTime() ?? -Infinity) > (automatic.checkedAt?.getTime() ?? -Infinity))
    )
    checks.set(id, {
      id, system: config.system, surface: config.surface, label: config.label ?? old?.label ?? check.label,
      current: useManual ? manual : automatic,
      other: useManual ? automatic : manual,
    })
  }
  return [...checks.values()]
}

export function dashboardHistory(health: SystemHealth | null, monitor: IndependentMonitor) {
  const external = 'recentEvents' in monitor ? monitor.recentEvents.map((event) => {
    const check = automaticChecks[event.id]
    return {
      id: `automatic.${event.id}.${event.kind}.${event.at}`, system: check.system, surface: check.surface,
      stage: event.stage, recovered: event.kind === 'recovered', time: new Date(event.at),
      source: 'Automatic check', runId: undefined,
    }
  }) : []
  const internal = (health?.recentRecoveries ?? []).map((event) => ({
    ...workflowGroups[event.workflow], id: event.id, stage: event.stage, recovered: true, time: event.time,
    source: manualOperations.has(event.source) ? 'Manual check' : 'Workflow run', runId: event.runId,
  }))
  return [...external, ...internal].sort((left, right) => right.time.getTime() - left.time.getTime())
}
