import { computeStatusTag, ENGAGEMENT_THRESHOLDS as thresholds, QUOTE_DEAD_AFTER_MS, type EngagementData, type StatusTag } from './score'
import { formatDuration } from './presentation'

export type DiaryViewerEvent = {
  id: string
  createdAt: Date
  eventType: string
  deviceType: string | null
  durationMs: number | null
  pageNumber: number | null
  scrollDepth: number | null
  recordedIpHash: string | null
  pdfRevisionFingerprint: string | null
}

type DiaryActivity = { key: string; label: string; reason: string; at: Date }

function statusReason(status: StatusTag, data: EngagementData, action: string | null): string {
  const seconds = Math.floor(data.totalTimeMs / 1000)
  const depth = data.maxScrollDepth
  if (status === 'dead') return 'The quote was still unopened three days after this revision was made available.'
  if (status === 'cold') return `Engagement was below Warm after opening, with ${seconds} seconds of active viewing and ${depth}% scroll depth.`
  if (status === 'warm') {
    const triggers = []
    if (data.totalTimeMs >= thresholds.warmTime) triggers.push(`${seconds} seconds of active viewing`)
    if (depth >= thresholds.warmScroll) triggers.push(`${depth}% scroll depth`)
    return `Tracked ${triggers.join(' and ')}.`
  }

  const triggers = []
  if ((data.totalTimeMs >= thresholds.quickTime && depth >= thresholds.quickScroll) ||
      (data.totalTimeMs >= thresholds.steadyTime && depth >= thresholds.steadyScroll)) {
    triggers.push(`${seconds} seconds of active viewing and ${depth}% scroll depth`)
  } else if (data.totalOpens >= 2 && (data.totalTimeMs >= thresholds.repeatTime || depth >= thresholds.repeatScroll)) {
    triggers.push(`${data.totalOpens} opens with ${seconds} seconds of active viewing and ${depth}% scroll depth`)
  }
  if (data.hasReturnVisit) triggers.push('the quote was opened on more than one day')
  if (action) triggers.push(action)
  if (data.uniqueDevices >= 2) triggers.push('the quote was opened on multiple device types')
  if (data.forwardingSuspected) triggers.push('the link may have been shared')
  return `${triggers.map(trigger => trigger[0].toUpperCase() + trigger.slice(1)).join('. ')}.`
}

export function quoteDiaryEvents(input: {
  revisionAt: Date
  pdfFingerprint: string
  enabledAt: Date
  from: Date
  until: Date
  events: DiaryViewerEvent[]
  forwardingSuspected: boolean
}): DiaryActivity[] {
  const { revisionAt, pdfFingerprint, enabledAt, from, until, events, forwardingSuspected } = input
  const deadline = new Date(revisionAt.getTime() + QUOTE_DEAD_AFTER_MS)
  const activity: DiaryActivity[] = []
  const openedDays = new Set<string>()
  const devices = new Set<string>()
  const IPs = new Set<string>()
  const pageTimes = new Map<number, number | null>()
  const data: EngagementData = {
    createdAt: revisionAt, totalOpens: 0, totalTimeMs: 0, maxScrollDepth: 0,
    uniqueSessions: 0, uniqueDevices: 0, forwardingSuspected: false, hasCta: false, hasReturnVisit: false,
  }
  let lastStatus: StatusTag | null = null
  let action: string | null = null
  let checkedDeadline = false

  function record(key: string, label: string, reason: string, at: Date) {
    if (at >= from && at < until) activity.push({ key: `${revisionAt.toISOString()}/${key}`, label, reason, at })
  }

  function classify(key: string, at: Date) {
    const status = computeStatusTag(data, at.getTime())
    if ((status === 'cold' && data.totalOpens === 0) || status === lastStatus) return
    lastStatus = status
    const pages = [...pageTimes.entries()].sort(([left], [right]) => left - right)
      .map(([page, ms]) => `p${page} ${ms === null ? '(time not recorded)' : ms > 0 && ms < 1000 ? '<1s' : formatDuration(ms)}`)
    const pageDetail = pages.length ? `Pages viewed (active time): ${pages.join(', ')}.` : 'No page views recorded yet.'
    record(`${key}/status/${status}`, status[0].toUpperCase() + status.slice(1), `${statusReason(status, data, action)}\n${pageDetail}`, at)
  }

  // Events are supplied in database order by (created_at, id).
  for (const event of events) {
    if (event.createdAt < revisionAt || event.createdAt >= until) continue
    // Older clients recorded no PDF identity. Use those rows only for the historical baseline.
    if (event.pdfRevisionFingerprint === null ? event.createdAt >= enabledAt : event.pdfRevisionFingerprint !== pdfFingerprint) continue
    if (!checkedDeadline && event.createdAt > deadline) {
      classify('deadline', deadline)
      checkedDeadline = true
    }
    if (event.recordedIpHash) IPs.add(event.recordedIpHash)
    if (event.eventType === 'open') {
      if (data.totalOpens === 0) record(`${event.id}/open`, 'First open', 'RGTools recorded the first opening of this tracked quote revision.', event.createdAt)
      data.totalOpens++
      openedDays.add(event.createdAt.toISOString().slice(0, 10))
      if (event.deviceType) devices.add(event.deviceType)
      data.uniqueDevices = devices.size
      data.hasReturnVisit = openedDays.size >= 2
      if (!data.forwardingSuspected && forwardingSuspected && IPs.size >= 2) {
        data.forwardingSuspected = true
        record('forwarding', 'Suspected forwarding', 'The link may have been shared. RGTools recorded viewing activity from more than one network address.', event.createdAt)
      }
    } else if (event.eventType === 'page_view' && event.pageNumber !== null && event.pageNumber > 0) {
      const previous = pageTimes.get(event.pageNumber) ?? null
      pageTimes.set(event.pageNumber, event.durationMs === null ? previous : (previous ?? 0) + event.durationMs)
    } else if (event.eventType === 'scroll') {
      data.maxScrollDepth = Math.max(data.maxScrollDepth, event.scrollDepth ?? 0)
    } else if (event.eventType === 'close') {
      data.totalTimeMs += event.durationMs ?? 0
    } else if (event.eventType === 'download' || event.eventType === 'cta') {
      data.hasCta = true
      action = event.eventType === 'download' ? 'the quote was downloaded' : 'a quote action was clicked'
    }
    classify(event.id, event.createdAt)
  }
  if (!checkedDeadline && deadline < until) classify('deadline', deadline)
  return activity
}
