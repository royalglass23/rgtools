import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { FeedbackState, PageHeader } from '@/components/precision-ui/PrecisionUI'
import { LossReviewDetail } from '@/modules/loss-review/LossReviewDetail'
import { lossReviewQueryString } from '@/modules/loss-review/LossReviewList'
import { LossReviewError, UUID, type LossReviewCase } from '@/modules/loss-review/domain'
import { requireLossReviewUser } from '@/modules/loss-review/permissions'
import { readLossReviewCase } from '@/modules/loss-review/repository'
import { currentLossReviewPublicationVersion, saveLossReviewAction } from '@/modules/loss-review/actions'
import { readLatestBoard6PublicationMeta } from '@/modules/loss-review/kanban-store'
import type { Board6PublicationMeta } from '@/modules/kanban/board6-publication'

export const dynamic = 'force-dynamic'

export default async function LossReviewJobPage({ params, searchParams }: {
  params: Promise<{ jobUuid: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  try { await requireLossReviewUser() }
  catch (error) {
    if (error instanceof LossReviewError) redirect('/?denied=loss-review')
    throw error
  }
  const { jobUuid } = await params
  if (!UUID.test(jobUuid)) notFound()
  const backHref = `/dashboard/loss-review?${lossReviewQueryString(await searchParams)}`
  let reviewCase: LossReviewCase | null
  let source: Board6PublicationMeta | null = null
  try {
    source = await readLatestBoard6PublicationMeta()
    reviewCase = await readLossReviewCase(jobUuid)
  }
  catch {
    return <><Link href={backHref}>Back to Loss review</Link><PageHeader title="Loss review" /><FeedbackState tone="error">This review could not load. Ask an administrator to check review storage.</FeedbackState></>
  }
  if (!reviewCase) notFound()
  return <LossReviewDetail key={jobUuid} reviewCase={reviewCase} saveAction={saveLossReviewAction} backHref={backHref} source={source} readSourceVersion={currentLossReviewPublicationVersion} />
}
