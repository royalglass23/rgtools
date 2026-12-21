import Link from 'next/link'
import { DataPanel, FeedbackState, PageHeader, PrecisionButton, StatusBadge, TableShell, precisionControlClassName } from '@/components/precision-ui/PrecisionUI'
import { requireSystemHealthAdmin } from '@/modules/system-health/access'
import { checkSystemsNow, checkHealthDependencies, recordHealthIssue, resolveHealthIssue } from '@/modules/system-health/actions'
import { dependencyChecksAvailable } from '@/modules/system-health/dependency-checks'
import { readIssues } from '@/modules/system-health/issues'
import { CHECK_LABELS, readIndependentMonitor } from '@/modules/system-health/independent-monitor'
import { getSystemHealth } from '@/modules/system-health/queries'
import { isRunId, isWorkflow, WORKFLOWS } from '@/modules/system-health/workflows'
import { HealthDashboard, HealthTime as Time } from './health-dashboard'

import { readManualChecks } from '@/modules/system-health/manual-checks'
import { INDEPENDENT_CHECK_IDS } from '@/modules/system-health/independent-checks'
import { CheckButton } from '@/modules/system-health/CheckButton'

const path = '/admin/system-health'
const headings = 'px-3 py-2 text-left font-semibold'
const cell = 'px-3 py-2 align-top'

export default async function SystemHealthPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await requireSystemHealthAdmin()
  const params = await searchParams
  const workflow = isWorkflow(params.workflow) ? params.workflow : undefined
  const runId = isRunId(params.run) ? params.run.toLowerCase() : undefined
  const [health, issues, independentMonitor] = await Promise.all([
    getSystemHealth({ workflow, runId }).catch(() => null),
    readIssues().catch(() => null),
    readIndependentMonitor(),
  ])
  const manualChecks = await readManualChecks().catch(() => null)
  const deployment = process.env.VERCEL_GIT_COMMIT_SHA

  return (
    <div className="space-y-5">
      <PageHeader title="System Health" description="Check active failures, system status, and recent recoveries. Times are shown in New Zealand time."
        actions={dependencyChecksAvailable() && (
          <div className="flex flex-wrap items-center gap-2">
            <form action={checkSystemsNow}><CheckButton all /></form>
            <form action={checkHealthDependencies}><PrecisionButton type="submit">Check dependencies</PrecisionButton></form>
            <span className="group relative inline-flex">
              <button type="button" aria-label="About dependency checks" aria-describedby="dependency-check-info" className="rounded-full border px-2 text-sm">i</button>
              <span id="dependency-check-info" role="tooltip" className="invisible absolute right-0 top-full z-10 w-72 rounded border bg-white p-3 text-sm shadow group-hover:visible group-focus-within:visible">
                Checks the calculator page and pricing, quote viewer, tracker endpoint, R2 storage and Neon connection. It does not test complete staff workflows or email delivery.
              </span>
            </span>
          </div>
        )} />
      <div id="system-checks"><DataPanel title="System checks">
        {params.check === 'unavailable' && <FeedbackState tone="error">The check result could not be saved. Try again.</FeedbackState>}
        {!manualChecks && <FeedbackState tone="error">Saved check results are unavailable.</FeedbackState>}
        <p className="mb-3 text-sm">Checks passed confirms the available dependency probes passed. Staff workflows still need real usage to verify. Last checked below records this assessment; workflow evidence timestamps remain separate.</p>
        <TableShell label="On-demand system checks"><table className="w-full text-sm">
          <thead><tr><th className={headings}>System</th><th className={headings}>Result</th><th className={headings}>Last checked</th><th className={headings}>Action</th></tr></thead>
          <tbody>{[...Object.entries(WORKFLOWS), ...INDEPENDENT_CHECK_IDS.map((id) => [`independent:${id}`, { label: CHECK_LABELS[id] }] as const)].map(([id, system]) => {
            const check = manualChecks?.find((item) => item.workflow === id)
            return <tr key={id}><th className={`${cell} text-left`}>{system.label}</th>
              <td className={cell}><StatusBadge tone={check?.result === 'Checks passed' ? 'positive' : check?.result === 'Failing' ? 'critical' : check?.result === 'Needs real workflow test' ? 'warning' : 'muted'}>{check?.result ?? 'Not checked yet'}</StatusBadge>{check?.detail && <div className="text-xs text-gray-600">{check.detail}</div>}</td>
              <td className={cell}><Time value={check?.checkedAt} /></td>
              <td className={cell}>{dependencyChecksAvailable() ? <form action={checkSystemsNow}><input type="hidden" name="system" value={id} /><CheckButton /></form> : 'Available in production'}</td>
            </tr>
          })}</tbody>
        </table></TableShell>
      </DataPanel></div>
      <HealthDashboard health={health} monitor={independentMonitor} expanded={params.system} />

      {health && !issues && <FeedbackState tone="error">Reported issues are unavailable. Refresh to try again.</FeedbackState>}
      {health && <>
        <details id="workflow-timeline" open={Boolean(workflow || params.run)} className="rounded-md border border-[var(--border-default)]">
          <summary className="cursor-pointer rounded-md bg-[var(--surface-elevated)] px-4 py-3 font-semibold focus-visible:outline focus-visible:outline-2">Workflow timeline</summary>
          <div className="border-t border-[var(--border-default)] bg-[var(--surface-elevated)] p-4">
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
          </div>
        </details>

        {issues && <div id="reported-issues">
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
        </div>}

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

    </div>
  )
}
