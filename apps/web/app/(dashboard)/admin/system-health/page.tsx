import Link from 'next/link'
import { DataPanel, FeedbackState, PageHeader, PrecisionButton, StatusBadge, TableShell, precisionControlClassName } from '@/components/precision-ui/PrecisionUI'
import { requireSystemHealthAdmin } from '@/modules/system-health/access'
import { checkHealthDependencies, recordHealthIssue, resolveHealthIssue } from '@/modules/system-health/actions'
import { dependencyChecksAvailable } from '@/modules/system-health/dependency-checks'
import { readIssues } from '@/modules/system-health/issues'
import { readIndependentMonitor, type IndependentMonitor } from '@/modules/system-health/independent-monitor'
import { getSystemHealth } from '@/modules/system-health/queries'
import { isRunId, isWorkflow, WORKFLOWS } from '@/modules/system-health/workflows'

const path = '/admin/system-health'
const headings = 'px-3 py-2 text-left font-semibold'
const cell = 'px-3 py-2 align-top'
const reachabilityChecks = new Set(['rgtools', 'calculator', 'viewer', 'tracker'])
const timeFormat = new Intl.DateTimeFormat('en-NZ', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Pacific/Auckland',
})

function Time({ value }: { value?: Date }) {
  return value ? <time dateTime={value.toISOString()}>{timeFormat.format(value)}</time> : '—'
}

function IndependentMonitoring({ monitor }: { monitor: IndependentMonitor }) {
  return (
    <DataPanel title="Independent monitoring">
      {!('checks' in monitor) ? (
        <FeedbackState tone={monitor.state === 'unconfigured' ? 'empty' : 'error'}>
          {monitor.state === 'unconfigured' ? 'The external monitor is not connected to RGTools yet.'
            : monitor.state === 'misconfigured' ? 'The external monitor connection is misconfigured.'
            : 'The external monitor could not be reached.'}
        </FeedbackState>
      ) : <>
        {monitor.state === 'waiting' ? <p className="text-sm">Waiting for the first scheduled check.</p>
          : <p className="mb-3 text-sm">Last completed check <Time value={monitor.lastCompletedAt ? new Date(monitor.lastCompletedAt) : undefined} />
            {monitor.state === 'stale' && <span> · Monitoring evidence is stale.</span>}
          </p>}
        {monitor.notificationIssue && <FeedbackState tone="error">The monitor reports a staff alert delivery problem.</FeedbackState>}
        {monitor.checks.length > 0 && <TableShell label="Independent checks">
          <table className="w-full text-sm">
            <thead><tr>
              <th scope="col" className={headings}>Check</th>
              <th scope="col" className={headings}>Status</th>
              <th scope="col" className={headings}>Stage</th>
              <th scope="col" className={headings}>Last success</th>
              <th scope="col" className={headings}>First failed check</th>
              <th scope="col" className={headings}>Recovered</th>
            </tr></thead>
            <tbody className="divide-y divide-gray-200">
              {monitor.checks.map((check) => {
                const reachable = reachabilityChecks.has(check.id)
                return <tr key={check.id}>
                  <th scope="row" className={`${cell} text-left`}>{check.label}</th>
                  <td className={cell}>
                    <StatusBadge tone={monitor.state === 'stale' ? 'warning'
                      : check.status === 'failing' ? 'critical' : check.status === 'healthy' ? (reachable ? 'info' : 'positive') : 'muted'}>
                      {monitor.state === 'stale' ? 'Stale' : check.status === 'healthy' ? (reachable ? 'Reachable' : 'Healthy')
                        : check.status === 'failing' ? 'Failing' : 'Unverified'}
                    </StatusBadge>
                  </td>
                  <td className={cell}>{check.stage}</td>
                  <td className={cell}><Time value={check.lastSuccessAt ? new Date(check.lastSuccessAt) : undefined} /></td>
                  <td className={cell}><Time value={check.incidentSince ? new Date(check.incidentSince) : undefined} /></td>
                  <td className={cell}><Time value={check.recoveredAt ? new Date(check.recoveredAt) : undefined} /></td>
                </tr>
              })}
            </tbody>
          </table>
        </TableShell>}
        {monitor.recentEvents.length > 0 && <ul className="mt-4 divide-y divide-gray-200 text-sm" aria-label="Recent monitoring incidents">
          {monitor.recentEvents.map((event) => <li key={`${event.id}.${event.kind}.${event.at}`} className="flex flex-wrap justify-between gap-2 py-2">
            <span>{event.kind === 'failed' ? 'Failed' : 'Recovered'} · {event.stage}</span><Time value={new Date(event.at)} />
          </li>)}
        </ul>}
      </>}
    </DataPanel>
  )
}

type HealthCheck = Awaited<ReturnType<typeof getSystemHealth>>['checks'][number]

function HealthTable({ label, checks }: { label: string; checks: HealthCheck[] }) {
  return (
    <TableShell label={label}>
      <table className="w-full text-sm">
        <thead><tr>
          <th scope="col" className={headings}>System</th>
          <th scope="col" className={headings}>Operation</th>
          <th scope="col" className={headings}>Status</th>
          <th scope="col" className={headings}>Latest evidence</th>
          <th scope="col" className={headings}>Last checked</th>
          <th scope="col" className={headings}>Last success</th>
        </tr></thead>
        <tbody className="divide-y divide-gray-200">
          {checks.map((check) => (
            <tr key={check.source}>
              <th scope="row" className={`${cell} text-left`}>{WORKFLOWS[check.workflow].label}</th>
              <td className={cell}>{check.label}</td>
              <td className={cell}>
                <StatusBadge tone={check.status === 'Failing' ? 'critical' : check.status === 'Healthy' ? 'positive'
                  : check.status === 'Reachable' ? 'info' : check.status === 'Stale' ? 'warning' : 'muted'}>
                  {check.status === 'Unknown' ? 'Unverified' : check.status}
                </StatusBadge>
              </td>
              <td className={cell}>{check.latestRun
                ? <Link className="underline" href={`${path}?run=${check.latestRun}#workflow-timeline`}>{check.detail}</Link>
                : check.detail}</td>
              <td className={cell}><Time value={check.lastChecked} /></td>
              <td className={cell}><Time value={check.lastSuccess} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableShell>
  )
}

export default async function SystemHealthPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await requireSystemHealthAdmin()
  const params = await searchParams
  const workflow = isWorkflow(params.workflow) ? params.workflow : undefined
  const runId = isRunId(params.run) ? params.run.toLowerCase() : undefined
  const [[health, issues], independentMonitor] = await Promise.all([
    Promise.all([
      getSystemHealth({ workflow, runId }),
      readIssues(),
    ]).catch(() => [null, null] as const),
    readIndependentMonitor(),
  ])
  const deployment = process.env.VERCEL_GIT_COMMIT_SHA
  const connection = (check: HealthCheck) => check.workflow === 'cloudflare' || check.workflow === 'neon'

  return (
    <div className="space-y-5">
      <PageHeader title="System Health" description="See which workflow failed, where it stopped, and when it recovered. Times are shown in New Zealand time."
        actions={dependencyChecksAvailable() && (
          <form action={checkHealthDependencies}><PrecisionButton type="submit">Check dependencies</PrecisionButton></form>
        )} />
      {!health || !issues ? <FeedbackState tone="error">System Health records are unavailable. Refresh to try again.</FeedbackState> : <>
        <DataPanel title="Workflow status">
          <HealthTable label="Workflow status" checks={health.checks.filter((check) => !connection(check))} />
          <p className="mt-3 text-sm text-gray-600">
            ServiceM8 add-on configuration <StatusBadge tone={health.nativeConfiguration === 'Configuration error' ? 'critical' : 'muted'}>{health.nativeConfiguration}</StatusBadge>
          </p>
          <p className="mt-2 text-sm text-gray-600">Quote Tracker status reflects requests received on each surface.</p>
        </DataPanel>

        <DataPanel title="Connected services">
          <HealthTable label="Connected services" checks={health.checks.filter(connection)} />
          <p className="mt-3 text-sm text-gray-600">Reachable confirms an endpoint responded to its check. R2 metadata and the Neon database query have separate results.</p>
          {!dependencyChecksAvailable() && <p className="mt-2 text-sm text-gray-600">Live dependency checks are available in production.</p>}
        </DataPanel>

        <div id="workflow-timeline">
          <DataPanel title="Workflow timeline">
            <form action={path} className="mb-4 flex flex-wrap items-end gap-3">
              <label className="grid gap-1 text-sm font-medium">Workflow
                <select className={precisionControlClassName} name="workflow" defaultValue={workflow ?? ''}>
                  <option value="">All monitored workflows</option>
                  {Object.entries(WORKFLOWS).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-sm font-medium">Run reference
                <input className={precisionControlClassName} name="run" defaultValue={typeof params.run === 'string' ? params.run.slice(0, 36) : ''} maxLength={36} />
              </label>
              <PrecisionButton type="submit" tone="secondary">Filter</PrecisionButton>
              {(workflow || params.run) && <Link href={path} className="text-sm underline">Clear filters</Link>}
            </form>
            {params.run && !runId
              ? <FeedbackState tone="error">Enter the full run reference shown in the timeline.</FeedbackState>
              : health.timeline.length === 0
                ? <FeedbackState tone="empty">No matching workflow events.</FeedbackState>
                : <TableShell label="Workflow timeline">
                  <table className="w-full text-sm">
                    <thead><tr>
                      <th scope="col" className={headings}>Result</th>
                      <th scope="col" className={headings}>Workflow and stage</th>
                      <th scope="col" className={headings}>Latest</th>
                      <th scope="col" className={headings}>First seen</th>
                      <th scope="col" className={headings}>Runs</th>
                    </tr></thead>
                    <tbody className="divide-y divide-gray-200">
                      {health.timeline.map((event) => (
                        <tr key={event.id}>
                          <td className={cell}><StatusBadge tone={event.status === 'Failed' ? 'critical' : 'positive'}>{event.status}</StatusBadge></td>
                          <th scope="row" className={`${cell} text-left`}>
                            {WORKFLOWS[event.workflow].label}<div className="font-normal">{event.stage}</div>
                          </th>
                          <td className={cell}><Time value={event.time} /></td>
                          <td className={cell}><Time value={event.firstSeen} /></td>
                          <td className={cell}><details>
                            <summary>{event.count} {event.count === 1 ? 'occurrence' : 'occurrences'}</summary>
                            <ul>{event.runIds.map((reference) => <li key={reference}>
                              <Link className="break-all font-mono text-xs underline" href={`${path}?run=${reference}#workflow-timeline`}>{reference}</Link>
                            </li>)}</ul>
                          </details></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableShell>}
            <p className="mt-3 text-sm text-gray-600">Showing up to 100 matching events. Repeat counts use the events in this view.</p>
          </DataPanel>
        </div>

        <div id="reported-issues">
          <DataPanel title="Reported issues">
            {params.issue === 'invalid' && <FeedbackState tone="error">Check the workflow, summary, run reference, and Linear issue number.</FeedbackState>}
            <form action={recordHealthIssue} className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-sm font-medium">Workflow
                <select className={precisionControlClassName} name="workflow" required defaultValue={workflow ?? 'work-orders-publication'}>
                  {Object.entries(WORKFLOWS).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-sm font-medium">Summary
                <input className={precisionControlClassName} name="summary" maxLength={140} required placeholder="Brief description without customer details" />
              </label>
              <label className="grid gap-1 text-sm font-medium">Run reference (optional)
                <input className={precisionControlClassName} name="runId" defaultValue={runId ?? ''} maxLength={36} />
              </label>
              <label className="grid gap-1 text-sm font-medium">Linear issue (optional)
                <input className={precisionControlClassName} name="linearIssue" placeholder="RG-417" maxLength={11} />
              </label>
              <div><PrecisionButton type="submit">Record issue</PrecisionButton></div>
            </form>
            {issues.length === 0 ? <p className="mt-4 text-sm text-gray-600">No reported issues.</p>
              : <ul className="mt-4 divide-y divide-gray-200">
                {issues.map((issue) => <li key={issue.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="space-y-1 break-words text-sm">
                    <div className="font-semibold">{issue.summary}</div>
                    <div>{WORKFLOWS[issue.workflow].label} · Opened <Time value={issue.openedAt} /></div>
                    {issue.runId && <Link className="mr-3 underline" href={`${path}?run=${issue.runId}#workflow-timeline`}>Related run</Link>}
                    {issue.linearIssue && <a className="underline" href={`https://linear.app/royalglass/issue/${issue.linearIssue}`}>{issue.linearIssue}</a>}
                  </div>
                  {issue.resolvedAt ? <div className="text-sm">Resolved <Time value={issue.resolvedAt} /></div>
                    : <form action={resolveHealthIssue}>
                      <input type="hidden" name="id" value={issue.id} />
                      <PrecisionButton type="submit" tone="secondary">Resolve</PrecisionButton>
                    </form>}
                </li>)}
              </ul>}
          </DataPanel>
        </div>

        <DataPanel title="Major changes">
          {deployment && /^[0-9a-f]{7,40}$/i.test(deployment) && <p className="mb-2 text-sm">Serving commit <code>{deployment.slice(0, 12)}</code></p>}
          {health.changes.length === 0 ? <FeedbackState tone="empty">No recorded configuration changes.</FeedbackState>
            : <ul className="divide-y divide-gray-200 text-sm">
              {health.changes.map((change) => <li key={change.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>{change.label}</span><Time value={change.time} />
              </li>)}
            </ul>}
        </DataPanel>

        <DataPanel title="Monitoring coverage">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="font-semibold">Web and database readiness</dt><dd>Independent probe endpoint available for a configured monitor.</dd></div>
            <div><dt className="font-semibold">Work Orders and Quote Tracker</dt><dd>Publication, shared ServiceM8 add-on launch, and Quote Tracker page operations.</dd></div>
            <div><dt className="font-semibold">Cost Calculator</dt><dd>Public page, active pricing, saved enquiries, ServiceM8 handoff and email provider acceptance. Interactive calculation and inbox delivery remain unverified.</dd></div>
            <div><dt className="font-semibold">Awaiting evidence</dt><dd>Cloudflare scheduled notifier, cleanup and Turnstile. Other integrations include OpenAI, Google Places, and Office Agent.</dd></div>
          </dl>
        </DataPanel>
      </>}
      <IndependentMonitoring monitor={independentMonitor} />
    </div>
  )
}
