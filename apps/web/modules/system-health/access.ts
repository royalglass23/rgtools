import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { users } from '@rgtools/db/schema'
import { eq } from 'drizzle-orm'
import { redirect } from 'next/navigation'

export async function requireSystemHealthAdmin() {
  const session = await auth()
  if (!session?.user?.id) redirect('/login')
  if (session.user.role !== 'admin') redirect('/?denied=system-health')
  const [current] = await db.select({ role: users.role }).from(users).where(eq(users.id, session.user.id)).limit(1)
  if (current?.role !== 'admin') redirect('/?denied=system-health')
  return session.user.id
}
