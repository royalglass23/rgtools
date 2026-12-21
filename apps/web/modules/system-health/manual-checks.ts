import { db } from '@/lib/db'
import { auditLog } from '@rgtools/db/schema'
import { desc, eq, and, sql } from 'drizzle-orm'
import { runDependencyChecks } from './dependency-checks'
import { isWorkflow, WORKFLOWS, type Workflow } from './workflows'

import { INDEPENDENT_CHECK_IDS, runIndependentCheck, type IndependentCheckId } from './independent-checks'

export type ManualTarget = Workflow | `independent:${IndependentCheckId}`
export function isManualTarget(value: unknown): value is ManualTarget {
  return isWorkflow(value) || (typeof value === 'string' && value.startsWith('independent:') && INDEPENDENT_CHECK_IDS.includes(value.slice(12) as IndependentCheckId))
}

const entityType = 'system-health.manual-check'
export const manualResults = ['Checks passed', 'Failing', 'Needs real workflow test', 'Check unavailable'] as const
export type ManualResult = typeof manualResults[number]
export type ManualCheck = { workflow: ManualTarget; result: ManualResult; detail?: string; checkedAt: Date }

export async function runManualChecks(actorId: string, selected?: ManualTarget, deps = {
  probe: runDependencyChecks,
  independent: runIndependentCheck,
  save: async (check: ManualCheck) => {
    await db.insert(auditLog).values({ actorId, entityType, action: 'system-health.manual-check.completed', detail: check })
  },
}) {
  const workflows: ManualTarget[] = selected ? [selected] : [...Object.keys(WORKFLOWS) as Workflow[], ...INDEPENDENT_CHECK_IDS.map((id) => `independent:${id}` as const)]
  const results: Array<{ workflow: Workflow; passed: boolean | null }> = []
  let unavailable = false
  if (!selected || isWorkflow(selected)) {
    try { await deps.probe(undefined, isWorkflow(selected) ? selected : undefined, results) } catch { unavailable = true }
  }
  await Promise.all(workflows.map(async (workflow) => {
    if (!isWorkflow(workflow)) {
      let result: ManualResult = 'Check unavailable'
      let detail = 'The probe could not complete.'
      try {
        const check = await deps.independent(workflow.slice(12) as IndependentCheckId)
        detail = check.detail
        result = check.result === 'healthy' ? 'Checks passed' : check.result === 'failing' ? 'Failing' : 'Check unavailable'
      } catch { /* Save an unavailable result without exposing connection details. */ }
      await deps.save({ workflow, result, detail, checkedAt: new Date() })
      return
    }
    const supported = ['cost-calculator', 'cloudflare', 'neon'].includes(workflow)
    const evidence = results.filter((item) => item.workflow === workflow)
    const result: ManualResult = !supported ? 'Needs real workflow test'
      : unavailable || !evidence.length ? 'Check unavailable'
        : evidence.some((item) => item.passed === false) ? 'Failing'
          : evidence.some((item) => item.passed === null) ? 'Check unavailable' : 'Checks passed'
    await deps.save({ workflow, result, checkedAt: new Date() })
  }))
}

export async function readManualChecks(): Promise<ManualCheck[]> {
  const target = sql<string>`${auditLog.detail}->>'workflow'`
  const rows = await db.selectDistinctOn([target], { detail: auditLog.detail, createdAt: auditLog.createdAt }).from(auditLog)
    .where(and(eq(auditLog.entityType, entityType), eq(auditLog.action, 'system-health.manual-check.completed')))
    .orderBy(target, desc(auditLog.createdAt))
  const seen = new Set<ManualTarget>()
  return rows.flatMap(({ detail, createdAt }) => {
    const value = detail as Record<string, unknown> | null
    if (!value || !isManualTarget(value.workflow) || seen.has(value.workflow)
      || !manualResults.includes(value.result as ManualResult)) return []
    seen.add(value.workflow)
    return [{ workflow: value.workflow, result: value.result as ManualResult, detail: typeof value.detail === 'string' ? value.detail : undefined, checkedAt: createdAt }]
  })
}
