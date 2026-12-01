import { redirect } from 'next/navigation'
import { LossReviewList } from '@/modules/loss-review/LossReviewList'
import { LossReviewError, type LossReviewCase } from '@/modules/loss-review/domain'
import { requireLossReviewUser } from '@/modules/loss-review/permissions'
import { readLossReviewCases } from '@/modules/loss-review/repository'

export const dynamic = 'force-dynamic'

export default async function LossReviewPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  try { await requireLossReviewUser() }
  catch (error) {
    if (error instanceof LossReviewError) redirect('/?denied=loss-review')
    throw error
  }
  const query = await searchParams
  let rows: LossReviewCase[] = [], loadFailed = false
  try { rows = await readLossReviewCases() }
  catch { loadFailed = true }
  return <LossReviewList rows={rows} searchParams={query} loadFailed={loadFailed} />
}
