import { eq } from 'drizzle-orm'
import { auditLog, users } from '@rgtools/db/schema'
import { db } from '@/lib/db'
import { UUID } from '@/modules/loss-review/domain'

export interface OpsActor { id: string; name: string; staffUuid: string; role: 'admin' }

export async function resolveOpsActor(staffUuid: string, database: Pick<typeof db, 'select'> = db): Promise<OpsActor | null> {
  if (!UUID.test(staffUuid)) return null
  const [user] = await database.select({ id: users.id, name: users.username, staffUuid: users.servicem8StaffUuid, role: users.role })
    .from(users).where(eq(users.servicem8StaffUuid, staffUuid)).limit(1)
  if (!user || user.role !== 'admin' || user.staffUuid !== staffUuid || !user.name.trim()) return null
  return { id: user.id, name: user.name, staffUuid: user.staffUuid, role: 'admin' }
}

export async function consumeOpsLaunch(replayId: string, actor: OpsActor, database: Pick<typeof db, 'insert'> = db): Promise<boolean> {
  if (!UUID.test(replayId) || !UUID.test(actor.id) || !UUID.test(actor.staffUuid) || actor.role !== 'admin') return false
  const rows = await database.insert(auditLog).values({
    id: replayId, actorId: actor.id, entityType: 'ops-dashboard.launch', action: 'ops-dashboard.launch.accepted',
    detail: { version: 1, staffUuid: actor.staffUuid },
  }).onConflictDoNothing({ target: auditLog.id }).returning({ id: auditLog.id })
  return rows.length === 1
}
