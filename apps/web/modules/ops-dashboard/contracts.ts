import type { PublicationEvent, StoredPublication } from '@/modules/kanban/publication'
import type { PublicationSummary } from '@/modules/kanban/publication-store'
import type { Board6PublicationMeta } from '@/modules/kanban/board6-publication'
import { OUTCOMES, type LossReviewCase, type LossReviewValues, type SaveDecisionInput, type ReviewState } from '@/modules/loss-review/domain'
import type { getTrackedQuoteOverview } from '@/modules/quote-tracker/overview-queries'
import type { getQuoteDetail, listQuotes } from '@/modules/quote-tracker/queries'
import type { TrackedPeriod } from '@/modules/quote-tracker/quote-period'
import type { getTrackedQuoteLinkState } from '@/modules/quote-tracker/create-tracked-quote'

export const OPS_REVIEW_STATES = ['Needs review', 'Existing entry needs reconciliation', 'Confirmed', 'Reviewed — Unknown'] as const satisfies readonly ReviewState[]
export const OPS_REVIEW_OUTCOMES = OUTCOMES

export const OPS_DASHBOARDS = [
  { id: 'work-orders', title: 'Work Orders', description: 'Review current work orders and installation readiness.' },
  { id: 'loss-review', title: 'Loss Review', description: 'Review source evidence and record a human decision.' },
  { id: 'quote-tracker', title: 'Quote Tracker', description: 'Review tracked quotes, engagement and recent activity.' },
] as const

export interface OpsNavigation {
  view: 'home' | 'work-orders' | 'loss-review' | 'loss-detail' | 'quote-tracker' | 'quote-list' | 'quote-detail'
  quoteId?: string
  quoteFrom?: 'quote-tracker' | 'quote-list'
  trackedIn?: TrackedPeriod
  attentionPage?: number
  attentionSize?: number
  activityPage?: number
  activitySize?: number
  quoteStatus?: string
  quoteOutcome?: string
  linkStatus?: string
  activity?: string
  sort?: string
  jobUuid?: string
  q?: string
  page?: number
  itemsPage?: number
  pageSize?: number
  itemsPageSize?: number
  historyPage?: number
  publication?: string
  changePage?: number
  reviewState?: string
  outcome?: string
  returnTo?: OpsLossNavigation
}
export interface OpsLossNavigation {
  view: 'loss-review'
  inline?: true
  q?: string
  page?: number
  pageSize?: number
  reviewState?: string
  outcome?: string
}
export type OpsCommand =
  | { kind: 'navigate'; navigation: OpsNavigation }
  | { kind: 'preview'; input: SaveDecisionInput }
  | { kind: 'save-review'; input: SaveDecisionInput }
  | { kind: 'save'; previewToken: string }
  | { kind: 'version'; view: 'work-orders' | 'loss-review' }
  | { kind: 'refresh-work-orders' }
  | { kind: 'show-quote-link' }
  | { kind: 'create-quote-link' }
  | { kind: 'reactivate-quote-link' }

export interface OpsSubmission { session: string; command: OpsCommand; returnTo?: OpsLossNavigation }
export interface OpsRenderContext {
  session: string
  actionUrl: string
  reviewerName: string
  canReviewLosses: boolean
  canTrackQuotes?: boolean
  scriptNonce: string
  sessionExpiresAt: number
  launchNavigation?: OpsNavigation
  quoteLinkBootstrap?: boolean
}
export type OpsScreen =
  | { view: 'home' }
  | { view: 'quote-tracker'; overview: Awaited<ReturnType<typeof getTrackedQuoteOverview>>; navigation: OpsNavigation }
  | { view: 'quote-list'; result: Awaited<ReturnType<typeof listQuotes>>; navigation: OpsNavigation }
  | { view: 'quote-detail'; detail: NonNullable<Awaited<ReturnType<typeof getQuoteDetail>>>; navigation: OpsNavigation }
  | { view: 'get-quote-link'; state: Awaited<ReturnType<typeof getTrackedQuoteLinkState>>; message?: string; generationAllowed?: boolean; proposalPilot?: boolean }
  | { view: 'work-orders'; latest: StoredPublication | null; navigation: OpsNavigation;
      publicationVersion?: string | null; history?: { events: PublicationSummary[]; hasNext: boolean }; selected?: PublicationEvent | null }
  | { view: 'loss-review'; cases: LossReviewCase[]; source: Board6PublicationMeta | null; navigation: OpsNavigation; publicationVersion?: string | null; editor?: OpsLossDetail }
  | OpsLossDetail
  | { view: 'error'; title: string; message: string }

export interface OpsLossDetail {
      view: 'loss-detail'; row: LossReviewCase; draft?: SaveDecisionInput; error?: string; notice?: string;
      returnTo?: OpsLossNavigation; publicationVersion?: string | null;
      preview?: { input: SaveDecisionInput; values: LossReviewValues; reviewState: string; token: string }
}
