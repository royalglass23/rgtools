import type { StoredPublication } from '@/modules/kanban/publication'
import type { Board6PublicationMeta } from '@/modules/kanban/board6-publication'
import type { LossReviewCase, LossReviewValues, SaveDecisionInput } from '@/modules/loss-review/domain'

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
}
export type OpsCommand =
  | { kind: 'navigate'; navigation: OpsNavigation }
  | { kind: 'preview'; input: SaveDecisionInput }
  | { kind: 'save'; previewToken: string }

export interface OpsSubmission { session: string; command: OpsCommand }
export interface OpsRenderContext { session: string; actionUrl: string; reviewerName: string }
export type OpsScreen =
  | { view: 'home' }
  | { view: 'work-orders'; latest: StoredPublication | null; navigation: OpsNavigation }
  | { view: 'loss-review'; cases: LossReviewCase[]; source: Board6PublicationMeta | null; navigation: OpsNavigation }
  | { view: 'loss-detail'; row: LossReviewCase; draft?: SaveDecisionInput; error?: string; notice?: string;
      preview?: { input: SaveDecisionInput; values: LossReviewValues; reviewState: string; token: string } }
  | { view: 'error'; title: string; message: string }
