import Link from 'next/link'
import { DataPanel, StatusBadge, type StatusTone } from '@/components/precision-ui/PrecisionUI'
import {
  dashboardChecks, dashboardHistory, systems,
  type DashboardCheck, type SystemHealth, type SystemId,
} from '@/modules/system-health/dashboard'
import type { IndependentMonitor } from '@/modules/system-health/independent-monitor'

const timeFormat = new Intl.DateTimeFormat('en-NZ', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Auckland',
})

export function HealthTime({ value }: { value?: Date }) {
  return value ? <time dateTime={value.toISOString()}>{timeFormat.format(value)}</time> : '—'
}

const statusTones = {
  Failing: 'critical', Stale: 'warning', Healthy: 'positive', Reachable: 'info',
  Unverified: 'muted', Paused: 'muted',
} as const

function SystemStatus({ checks }: { checks: DashboardCheck[] }) {
  const count = (status: keyof typeof statusTones) => checks.filter(({ current }) => current.status === status).length
  const failed = count('Failing')
  const stale = count('Stale')
  const unverified = count('Unverified')
  const paused = count('Paused')
  const passing = count('Healthy') + count('Reachable')
  const summary = [
    failed && `${failed} failing`, stale && `${stale} stale`,
    unverified && `${unverified} unverified`, paused && `${paused} paused`,
    passing && `${passing} passing`,
  ].filter(Boolean).join(' · ')
  const tone: StatusTone = failed ? 'critical' : stale ? 'warning' : unverified || !passing ? 'muted' : 'positive'

  return <StatusBadge tone={tone}>{summary || 'Unverified'}</StatusBadge>
}

const healthPath = '/admin/system-health'
const systemLink = (id: SystemId) => `${healthPath}?system=${id}#system-${id}`
const runLink = (id: string) => `${healthPath}?run=${id}#workflow-timeline`

function CheckList({ checks }: { checks: DashboardCheck[] }) {
  if (!checks.length) return <p className="py-2 text-sm text-[var(--text-secondary)]">No check evidence available.</p>

  return <ul className="divide-y divide-[var(--border-default)]">
    {checks.map(({ id, label, current, other }) => <li key={id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0 space-y-1">
        <h4 className="font-semibold">{label}</h4>
        <p className="break-words text-sm">
          {current.runId ? <Link className="underline" href={runLink(current.runId)}>{current.stage}</Link> : current.stage}
        </p>
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-[var(--text-secondary)]">
          {current.lastSuccess && <span>Last success <HealthTime value={current.lastSuccess} /></span>}
          {current.incidentSince && <span>First failed check <HealthTime value={current.incidentSince} /></span>}
          {current.recoveredAt && <span>Recovered <HealthTime value={current.recoveredAt} /></span>}
        </p>
        {other?.checkedAt && <p className="text-sm text-[var(--text-secondary)]">
          {other.source} · {other.status} · <HealthTime value={other.checkedAt} />
          {other.runId && <> · <Link className="underline" href={runLink(other.runId)}>View evidence</Link></>}
        </p>}
      </div>
      <div className="flex flex-wrap items-baseline gap-2 sm:flex-col sm:items-end sm:gap-1">
        <StatusBadge tone={statusTones[current.status]}>{current.status}</StatusBadge>
        <span className="text-sm text-[var(--text-secondary)]">
          {current.source}{current.checkedAt && <> · <HealthTime value={current.checkedAt} /></>}
        </span>
      </div>
    </li>)}
  </ul>
}

function Chevron() {
  return <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-5 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none">
    <path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

export function HealthDashboard({ health, monitor, expanded }: {
  health: SystemHealth | null
  monitor: IndependentMonitor
  expanded: unknown
}) {
  const checks = dashboardChecks(health, monitor)
  const history = dashboardHistory(health, monitor)
  const recoveries = history.filter(({ recovered }) => recovered).slice(0, 5)
  const lastRun = 'lastCompletedAt' in monitor && monitor.lastCompletedAt ? new Date(monitor.lastCompletedAt) : undefined
  const monitorProblem = monitor.state === 'unavailable' ? 'The independent monitor could not be reached.'
    : monitor.state === 'misconfigured' ? 'The independent monitor connection needs configuration.'
    : monitor.state === 'stale' ? 'The independent monitor has not completed a check in more than 45 minutes.'
    : null
  const alertProblem = 'notificationIssue' in monitor && monitor.notificationIssue
  const configurationProblem = health?.nativeConfiguration === 'Configuration error'
  const attention = checks.filter(({ current }) => current.status === 'Failing' ||
    (current.status === 'Stale' && current.source !== 'Automatic check'))
    .sort((left, right) => Number(right.current.status === 'Failing') - Number(left.current.status === 'Failing') ||
      (right.current.checkedAt?.getTime() ?? 0) - (left.current.checkedAt?.getTime() ?? 0))

  const attentionMessages = [
    monitorProblem,
    alertProblem ? 'The independent monitor reports a staff alert delivery problem.' : null,
    !health ? 'Workflow records are unavailable.' : null,
  ].filter((message) => message !== null)

  return <>
    <DataPanel title="Needs attention">
      {attention.length === 0 && attentionMessages.length === 0 && !configurationProblem
        ? <p className="text-sm text-[var(--text-secondary)]">No active failures or stale monitoring detected.</p>
        : <ul className="divide-y divide-[var(--border-default)] text-sm">
          {attention.map(({ id, system, surface, label, current }) => <li key={id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
            <div className="min-w-0">
              <p className="font-semibold">
                <Link href={systemLink(system)} className="underline decoration-[var(--border-strong)] underline-offset-4">
                  {[systems[system], surface, label].filter(Boolean).join(' · ')}
                </Link>
              </p>
              <p className="mt-1 text-[var(--text-secondary)]">{current.stage} · {current.source}
                {current.checkedAt && <> · <HealthTime value={current.checkedAt} /></>}
              </p>
              {current.lastSuccess && <p className="mt-1 text-[var(--text-secondary)]">Last success <HealthTime value={current.lastSuccess} /></p>}
            </div>
            <StatusBadge tone={statusTones[current.status]}>{current.status}</StatusBadge>
          </li>)}
          {configurationProblem && <li className="py-3 first:pt-0 last:pb-0">
            <Link className="font-semibold underline" href={systemLink('quote-tracker')}>Quote Tracker · ServiceM8</Link>
            <p className="text-[var(--text-secondary)]">The add-on configuration could not be loaded.</p>
          </li>}
          {attentionMessages.map((message) => <li key={message} className="py-3 first:pt-0 last:pb-0">{message}</li>)}
        </ul>}
    </DataPanel>

    <DataPanel title="Systems" actions={lastRun
      ? <span className="text-sm text-[var(--text-secondary)]">Last automatic round <HealthTime value={lastRun} /></span>
      : undefined}>
      {monitor.state === 'unconfigured' && <p className="mb-3 text-sm text-[var(--text-secondary)]">Automatic monitoring is unverified. Connect the independent monitor to see scheduled checks.</p>}
      {monitor.state === 'waiting' && <p className="mb-3 text-sm text-[var(--text-secondary)]">Waiting for the first automatic round.</p>}
      <div className="divide-y divide-[var(--border-default)] rounded-md border border-[var(--border-default)]">
        {(Object.keys(systems) as SystemId[]).map((id) => {
          const group = checks.filter(({ system }) => system === id)
          const serviceM8 = group.filter(({ surface }) => surface === 'ServiceM8')
          const web = group.filter(({ surface }) => surface === 'RGTools')
          const events = history.filter(({ system }) => system === id).slice(0, 5)
          return <details key={id} id={`system-${id}`} open={expanded === id} className="group scroll-mt-4">
            <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 p-3 hover:bg-[var(--surface-subtle)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] [&::-webkit-details-marker]:hidden sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:px-4">
              <span className="font-semibold">{systems[id]}</span>
              <span className="col-span-2 row-start-2 flex flex-wrap gap-2 sm:col-span-1 sm:col-start-2 sm:row-start-1">
                {id === 'quote-tracker' ? <>
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-sm">
                    ServiceM8 {configurationProblem && <StatusBadge tone="critical">Configuration error</StatusBadge>}
                    <SystemStatus checks={serviceM8} />
                  </span>
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-sm">RGTools <SystemStatus checks={web} /></span>
                </> : <SystemStatus checks={group} />}
              </span>
              <span className="col-start-2 row-start-1 sm:col-start-3"><Chevron /></span>
            </summary>
            <div className="border-t border-[var(--border-default)] px-3 py-2 sm:px-4">
              {id === 'quote-tracker' ? <>
                <div className="grid gap-3 lg:grid-cols-2 lg:divide-x lg:divide-[var(--border-default)]">
                  <section aria-label="ServiceM8 checks" className="min-w-0 py-2 lg:pr-3">
                    <h3 className="font-semibold">ServiceM8</h3>
                    <p className="pt-1 text-sm text-[var(--text-secondary)]">The automatic preflight checks the published menu and callback. Signed launches and embedded views have separate results.</p>
                    {health && <p className="pt-1 text-sm text-[var(--text-secondary)]">Add-on configuration · {health.nativeConfiguration}</p>}
                    <CheckList checks={serviceM8} />
                  </section>
                  <section aria-label="RGTools Quote Tracker checks" className="min-w-0 py-2 lg:pl-3">
                    <h3 className="font-semibold">RGTools</h3>
                    <CheckList checks={web} />
                  </section>
                </div>
              </> : <CheckList checks={group} />}
              {events.length > 0 && <div className="border-t border-[var(--border-default)] py-3">
                <h3 className="font-semibold">Recent incidents</h3>
                <ul aria-label={`${systems[id]} recent incidents`} className="mt-1 grid gap-1.5 text-sm text-[var(--text-secondary)]">
                  {events.map((event) => <li key={event.id} className="flex flex-wrap justify-between gap-x-3">
                    <span>{event.surface && `${event.surface} · `}{event.recovered ? 'Recovered' : 'Failed'} · {event.stage}
                      {event.runId && <> · <Link className="underline" href={runLink(event.runId)}>View run</Link></>}
                    </span>
                    <HealthTime value={event.time} />
                  </li>)}
                </ul>
              </div>}
            </div>
          </details>
        })}
      </div>
    </DataPanel>

    <DataPanel title="Recently recovered">
      {recoveries.length === 0 ? <p className="text-sm text-[var(--text-secondary)]">No recent recoveries recorded.</p>
        : <ul className="divide-y divide-[var(--border-default)] text-sm">
          {recoveries.map((event) => <li key={event.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
            <div>
              <Link href={event.runId ? runLink(event.runId) : systemLink(event.system)} className="font-semibold underline decoration-[var(--border-strong)] underline-offset-4">
                {[systems[event.system], event.surface, event.stage].filter(Boolean).join(' · ')}
              </Link>
              <p className="mt-1 text-[var(--text-secondary)]">{event.source}</p>
            </div>
            <span className="font-medium"><HealthTime value={event.time} /></span>
          </li>)}
        </ul>}
    </DataPanel>
  </>
}
