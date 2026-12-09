import { db } from '@/lib/db'
import { auditLog, errorLog } from '@rgtools/db/schema'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { PUBLICATION_ENTITY } from '@/modules/kanban/publication'
import { getOpsConfig } from '@/modules/ops-dashboard/config'
import { buildTimeline, describeHealth, readEvent, type HealthEvent } from './health'
import { DEPENDENCY_CHECK_SOURCES, PUBLIC_CHECK_SOURCES, quoteStorageUsesR2 } from './dependency-checks'
import { operations, type Workflow } from './workflows'

const workflowFields = {
  id: errorLog.id,
  source: errorLog.source,
  level: errorLog.level,
  requestId: errorLog.requestId,
  stage: sql<string | null>`${errorLog.metadata}->>'stage'`.as('stage'),
  createdAt: errorLog.createdAt,
}
const publicationSource = 'system-health.work-orders-publication.publication'

function healthLedger() {
  const reportedEvents = db.select(workflowFields).from(errorLog)
    .where(and(
      inArray(errorLog.source, operations.map(({ source }) => source)),
      sql`not (${errorLog.source} = ${publicationSource} and ${errorLog.level} = 'info')`,
    ))
  const acceptedPublications = db.select({
    id: auditLog.id,
    source: sql<string>`${publicationSource}::text`.as('source'),
    level: sql<string>`'info'::text`.as('level'),
    requestId: sql<string | null>`${auditLog.id}::text`.as('request_id'),
    stage: sql<string | null>`'published'::text`.as('stage'),
    createdAt: auditLog.createdAt,
  }).from(auditLog)
    .where(and(eq(auditLog.entityType, PUBLICATION_ENTITY), eq(auditLog.action, 'kanban.publication.accepted')))

  return db.$with('health_events').as(reportedEvents.unionAll(acceptedPublications))
}
const majorEvents: Readonly<Record<string, string>> = {
  'quote.settings_updated': 'Quote Tracker settings changed',
  'access.menu_availability_updated': 'Menu availability changed',
  'user.servicem8_staff_uuid.updated': 'ServiceM8 staff link changed',
}

function nativeConfigurationStatus() {
  try {
    return getOpsConfig() ? 'Configured' : 'Disabled'
  } catch {
    return 'Configuration error'
  }
}

export async function getSystemHealth(filters: { workflow?: Workflow; runId?: string }) {
  const ledger = healthLedger()
  const select = db.with(ledger)
  const newest = [desc(ledger.createdAt), desc(ledger.id)] as const
  const selectedSources = filters.workflow
    ? inArray(ledger.source, operations.filter(({ workflow }) => workflow === filters.workflow).map(({ source }) => source))
    : undefined
  const recentEvents = () => select.select({
    id: ledger.id, source: ledger.source, level: ledger.level, requestId: ledger.requestId, stage: ledger.stage, createdAt: ledger.createdAt,
    precededByFailure: sql<boolean>`case when health_events.level = 'info' then coalesce((
      select prior.level = 'error' from health_events as prior
      where prior.source = health_events.source and (prior.created_at, prior.id) < (health_events.created_at, health_events.id)
      order by prior.created_at desc, prior.id desc limit 1
    ), false) else false end`,
  }).from(ledger)
  const filtered = Boolean(filters.workflow || filters.runId)
  const [latestRows, successes, recentRows, changes, unfilteredRows] = await Promise.all([
    select.selectDistinctOn([ledger.source]).from(ledger).orderBy(ledger.source, ...newest),
    select.selectDistinctOn([ledger.source]).from(ledger).where(eq(ledger.level, 'info')).orderBy(ledger.source, ...newest),
    recentEvents().where(and(selectedSources, filters.runId ? eq(ledger.requestId, filters.runId) : undefined))
      .orderBy(...newest).limit(100),
    db.select({ id: auditLog.id, action: auditLog.action, time: auditLog.createdAt }).from(auditLog)
      .where(inArray(auditLog.action, Object.keys(majorEvents))).orderBy(desc(auditLog.createdAt)).limit(15),
    filtered ? recentEvents().orderBy(...newest).limit(100) : null,
  ])
  const latest = new Map(latestRows.map((row) => [row.source, readEvent(row)]))
  const lastSuccess = new Map(successes.map((row) => [row.source, readEvent(row)?.time]))
  const now = new Date()
  const maxAgeMinutes = Number(process.env.SYSTEM_HEALTH_WORK_ORDERS_MAX_AGE_MINUTES)
  const publicationOptions = {
    paused: process.env.SYSTEM_HEALTH_WORK_ORDERS_PAUSED === 'true',
    staleAfterMs: Number.isSafeInteger(maxAgeMinutes) && maxAgeMinutes > 0 && maxAgeMinutes <= 525_600
      ? maxAgeMinutes * 60_000 : undefined,
    now,
  }

  const toTimeline = (rows: typeof recentRows) => buildTimeline(rows.map(readEvent).filter((event): event is HealthEvent => event !== null))
  const timeline = toTimeline(recentRows)
  const recentRecoveries = (unfilteredRows ? toTimeline(unfilteredRows) : timeline).filter(({ status }) => status === 'Recovered')

  return {
    nativeConfiguration: nativeConfigurationStatus(),
    checks: operations.map((operation) => {
      const publication = operation.workflow === 'work-orders-publication'
      const latestEvent = latest.get(operation.source) ?? undefined
      const success = lastSuccess.get(operation.source)
      const inactiveR2 = operation.source === 'system-health.cloudflare.storage' && !quoteStorageUsesR2()
      const dependencyOptions = {
        now,
        reachableOnly: PUBLIC_CHECK_SOURCES.has(operation.source),
        staleAfterMs: 24 * 60 * 60 * 1_000,
        staleDetail: 'The last successful check is more than 24 hours old.',
      }
      return {
        ...operation,
        latestRun: latestEvent?.runId,
        lastChecked: latestEvent?.time,
        lastSuccess: success,
        ...(inactiveR2
          ? { status: 'Unknown' as const, detail: 'R2 is not selected for RGTools quote storage.' }
          : describeHealth(latestEvent, success, publication ? publicationOptions : DEPENDENCY_CHECK_SOURCES.has(operation.source) ? dependencyOptions : { now })),
      }
    }),
    timeline,
    recentRecoveries,
    changes: changes.map((change) => ({ ...change, label: majorEvents[change.action] })),
  }
}
