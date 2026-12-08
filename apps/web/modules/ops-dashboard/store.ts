import { eq } from 'drizzle-orm'
import { auditLog, users } from '@rgtools/db/schema'
import { db } from '@/lib/db'
import { createServiceM8RequestFromEnv, type ServiceM8FetchRequest } from '@/lib/servicem8/client'
import { isRecord, UUID } from '@/modules/loss-review/domain'

export interface OpsActor { id: string; name: string; staffUuid: string; role: 'admin' | 'staff' }

export async function resolveOpsActor(staffUuid: string, database: Pick<typeof db, 'select'> = db): Promise<OpsActor | null> {
  if (!UUID.test(staffUuid)) return null
  const [user] = await database.select({ id: users.id, name: users.username, staffUuid: users.servicem8StaffUuid, role: users.role })
    .from(users).where(eq(users.servicem8StaffUuid, staffUuid)).limit(1)
  if (!user || !['admin', 'staff'].includes(user.role) || user.staffUuid !== staffUuid || !user.name.trim()) return null
  return { id: user.id, name: user.name, staffUuid: user.staffUuid, role: user.role }
}

export async function lookupOpsStaffName(staffUuid: string, request?: ServiceM8FetchRequest): Promise<string | null> {
  if (!UUID.test(staffUuid)) return null
  try {
    const read = request ?? createServiceM8RequestFromEnv({ timeoutMs: 3000, retry: { maxAttempts: 1 } })
    const response = await read(`/staff/${staffUuid}.json`, { redirect: 'error' })
    if (!response.ok) return null
    const staff = await response.json()
    if (!isRecord(staff) || typeof staff.uuid !== 'string' || staff.uuid.toLowerCase() !== staffUuid.toLowerCase()) return null
    const name = [staff.first, staff.last].map(part => typeof part === 'string' ? part.trim() : '').filter(Boolean).join(' ')
    return name || null
  } catch {
    return null
  }
}

export async function consumeOpsLaunch(replayId: string, actor: OpsActor, database: Pick<typeof db, 'insert'> = db): Promise<boolean> {
  if (!UUID.test(replayId) || !UUID.test(actor.id) || !UUID.test(actor.staffUuid) || !['admin', 'staff'].includes(actor.role)) return false
  const rows = await database.insert(auditLog).values({
    id: replayId, actorId: actor.id, entityType: 'ops-dashboard.launch', action: 'ops-dashboard.launch.accepted',
    detail: { version: 1, staffUuid: actor.staffUuid },
  }).onConflictDoNothing({ target: auditLog.id }).returning({ id: auditLog.id })
  return rows.length === 1
}
