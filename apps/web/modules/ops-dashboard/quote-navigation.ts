import type { OpsNavigation } from './contracts'

/** Translate bounded native field names to the existing Quote Tracker reader contract. */
export function quoteSearchParams(navigation: OpsNavigation): Record<string, string | undefined> {
  return {
    trackedIn: navigation.trackedIn,
    attentionPage: navigation.attentionPage?.toString(), attentionSize: navigation.attentionSize?.toString(),
    activityPage: navigation.activityPage?.toString(), activitySize: navigation.activitySize?.toString(),
    search: navigation.q, page: navigation.page?.toString(), size: navigation.pageSize?.toString(),
    status: navigation.quoteStatus, outcome: navigation.quoteOutcome, linkStatus: navigation.linkStatus,
    activity: navigation.activity, sort: navigation.sort,
  }
}
