import { getDashboardUser } from '@/lib/dashboard-access'
import { LossReviewError } from './domain'

export function canReviewLosses(user: { role: string } | null): boolean {
  return user?.role === 'admin'
}

export async function requireLossReviewUser() {
  const user = await getDashboardUser()
  if (!user || !canReviewLosses(user)) {
    throw new LossReviewError('Loss review requires an administrator.')
  }
  return user
}
