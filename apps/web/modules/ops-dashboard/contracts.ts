import type { PublicationEvent, StoredPublication } from '@/modules/kanban/publication'
import type { PublicationSummary } from '@/modules/kanban/publication-store'
import type { Board6PublicationMeta } from '@/modules/kanban/board6-publication'
import { OUTCOMES, type LossReviewCase, type LossReviewValues, type SaveDecisionInput, type ReviewState } from '@/modules/loss-review/domain'

export const OPS_REVIEW_STATES = ['Needs review', 'Existing entry needs reconciliation', 'Confirmed', 'Reviewed — Unknown'] as const satisfies readonly ReviewState[]
export const OPS_REVIEW_OUTCOMES = OUTCOMES

export const OPS_DASHBOARDS = [
  { id: 'work-orders', title: 'Work Orders', description: 'Review current work orders and installation readiness.' },
  { id: 'loss-review', title: 'Loss Review', description: 'Review source evidence and record a human decision.' },
] as const

export interface OpsNavigation {
  view: 'home' | 'work-orders' | 'loss-review' | 'loss-detail'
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
  q?: string
  page?: number
  pageSize?: number
  reviewState?: string
  outcome?: string
}
export type OpsCommand =
  | { kind: 'navigate'; navigation: OpsNavigation }
  | { kind: 'preview'; input: SaveDecisionInput }
  | { kind: 'save'; previewToken: string }
  | { kind: 'version'; view: 'work-orders' | 'loss-review' }
  | { kind: 'refresh-work-orders' }

export interface OpsSubmission { session: string; command: OpsCommand; returnTo?: OpsLossNavigation }
export interface OpsRenderContext {
  session: string
  actionUrl: string
  reviewerName: string
  canReviewLosses: boolean
  scriptNonce: string
  sessionExpiresAt: number
  launchNavigation?: OpsNavigation
}
export type OpsScreen =
  | { view: 'home' }
  | { view: 'work-orders'; latest: StoredPublication | null; navigation: OpsNavigation;
      publicationVersion?: string | null; history?: { events: PublicationSummary[]; hasNext: boolean }; selected?: PublicationEvent | null }
  | { view: 'loss-review'; cases: LossReviewCase[]; source: Board6PublicationMeta | null; navigation: OpsNavigation; publicationVersion?: string | null }
  | { view: 'loss-detail'; row: LossReviewCase; draft?: SaveDecisionInput; error?: string; notice?: string;
      returnTo?: OpsLossNavigation; publicationVersion?: string | null;
      preview?: { input: SaveDecisionInput; values: LossReviewValues; reviewState: string; token: string } }
  | { view: 'error'; title: string; message: string }
