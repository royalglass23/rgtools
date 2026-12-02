'use server'

import { requireDashboardUser } from '@/lib/dashboard-access'
import { readPublicationVersion } from './publication-store'
import { dispatchWorkOrdersRefresh, type RefreshStart } from './bot-refresh-service'

export async function startPublishedRefresh(): Promise<RefreshStart> {
  await requireDashboardUser()
  return dispatchWorkOrdersRefresh()
}
export async function currentPublicationVersion(): Promise<string | null> {
  await requireDashboardUser()
  return readPublicationVersion()
}
