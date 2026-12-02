import { handleOpsView } from '@/modules/ops-dashboard/controller'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  return handleOpsView(request)
}
