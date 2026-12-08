'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requireSystemHealthAdmin } from './access'
import { readIssueDetails, recordIssue, resolveIssue } from './issues'
import { isRunId } from './workflows'
import { dependencyChecksAvailable, runDependencyChecks } from './dependency-checks'

const path = '/admin/system-health'

export async function checkHealthDependencies() {
  await requireSystemHealthAdmin()
  if (!dependencyChecksAvailable()) redirect(path)

  const runId = await runDependencyChecks()
  revalidatePath(path)
  redirect(`${path}?run=${runId}#workflow-timeline`)
}

export async function recordHealthIssue(form: FormData) {
  const admin = await requireSystemHealthAdmin()
  const summary = form.get('summary')
  const linearIssue = form.get('linearIssue')
  const issue = readIssueDetails({
    workflow: form.get('workflow'),
    summary: typeof summary === 'string' ? summary.trim() : summary,
    runId: form.get('runId') || undefined,
    linearIssue: typeof linearIssue === 'string' ? linearIssue.trim().toUpperCase() || undefined : linearIssue,
  })
  if (!issue) redirect(`${path}?issue=invalid`)

  await recordIssue(admin, issue)
  revalidatePath(path)
  redirect(`${path}#reported-issues`)
}

export async function resolveHealthIssue(form: FormData) {
  const admin = await requireSystemHealthAdmin()
  const id = form.get('id')
  if (!isRunId(id)) redirect(`${path}?issue=invalid`)
  await resolveIssue(admin, id)
  revalidatePath(path)
  redirect(`${path}#reported-issues`)
}
