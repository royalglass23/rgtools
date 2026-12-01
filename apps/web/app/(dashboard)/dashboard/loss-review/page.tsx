import { redirect } from 'next/navigation'
import { LossReviewList } from '@/modules/loss-review/LossReviewList'
import { LossReviewError, type LossReviewCase } from '@/modules/loss-review/domain'
import { requireLossReviewUser } from '@/modules/loss-review/permissions'
import { readLossReviewCases } from '@/modules/loss-review/repository'
import { currentLossReviewPublicationVersion } from '@/modules/loss-review/actions'
import { readLatestBoard6PublicationMeta } from '@/modules/loss-review/kanban-store'
import type { Board6PublicationMeta } from '@/modules/kanban/board6-publication'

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
  let source: Board6PublicationMeta | null = null
  try {
    source = await readLatestBoard6PublicationMeta()
    rows = await readLossReviewCases()
  }
  catch { loadFailed = true }
  return <LossReviewList rows={rows} searchParams={query} loadFailed={loadFailed} source={source} readSourceVersion={currentLossReviewPublicationVersion} />
}
