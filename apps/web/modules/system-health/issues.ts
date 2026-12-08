import { randomUUID } from 'node:crypto'
import { db } from '@/lib/db'
import { auditLog } from '@rgtools/db/schema'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { isRunId, isWorkflow, type Workflow } from './workflows'

const entityType = 'system-health.issue'
const opened = 'system-health.issue.opened'
const resolved = 'system-health.issue.resolved'

type IssueDetails = { workflow: Workflow; summary: string; runId?: string; linearIssue?: string }

export function readIssueDetails(value: unknown): IssueDetails | null {
  if (!value || typeof value !== 'object') return null
  const { workflow, summary, runId, linearIssue } = value as Record<string, unknown>
  if (!isWorkflow(workflow) || typeof summary !== 'string' || !summary.trim() || summary.length > 140 || /[\x00-\x1f\x7f]/.test(summary)) return null
  if (runId !== undefined && !isRunId(runId)) return null
  if (linearIssue !== undefined && !(typeof linearIssue === 'string' && /^RG-\d{1,8}$/.test(linearIssue))) return null
  return { workflow, summary: summary.trim(), runId, linearIssue }
}

export async function readIssues() {
  const rows = await db.select({
    id: auditLog.id, resolutionId: auditLog.targetId, detail: auditLog.detail, openedAt: auditLog.createdAt,
  }).from(auditLog).where(and(eq(auditLog.entityType, entityType), eq(auditLog.action, opened)))
    .orderBy(desc(auditLog.createdAt)).limit(25)
  const resolutionIds = rows.map((row) => row.resolutionId).filter(isRunId)
  const resolutions = resolutionIds.length
    ? await db.select({ id: auditLog.id, time: auditLog.createdAt }).from(auditLog)
      .where(and(eq(auditLog.entityType, entityType), eq(auditLog.action, resolved), inArray(auditLog.id, resolutionIds)))
    : []
  const resolutionTimes = new Map(resolutions.map(({ id, time }) => [id, time]))
  return rows.flatMap(({ id, resolutionId, detail, openedAt }) => {
    const issue = readIssueDetails(detail)
    return issue ? [{ id, openedAt, resolvedAt: resolutionId ? resolutionTimes.get(resolutionId) : undefined, ...issue }] : []
  })
}

export async function recordIssue(actorId: string, detail: IssueDetails) {
  await db.insert(auditLog).values({ actorId, entityType, action: opened, targetId: randomUUID(), detail })
}

export async function resolveIssue(actorId: string, id: string) {
  const [issue] = await db.select({ resolutionId: auditLog.targetId }).from(auditLog)
    .where(and(eq(auditLog.id, id), eq(auditLog.entityType, entityType), eq(auditLog.action, opened))).limit(1)
  if (!issue?.resolutionId) return
  await db.insert(auditLog).values({ id: issue.resolutionId, actorId, entityType, action: resolved, targetId: id })
    .onConflictDoNothing({ target: auditLog.id })
}
