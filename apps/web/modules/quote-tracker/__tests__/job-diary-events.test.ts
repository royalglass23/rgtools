import { describe, expect, it } from 'vitest'
import { quoteDiaryEvents, type DiaryViewerEvent } from '../job-diary-events'

const date = (offset: number) => new Date(Date.UTC(2026, 11, 10) + offset * 1000)
const day = 86400
const matchingRevision = { pdfFingerprint: 'current', enabledAt: date(0) }
const event = (offset: number, eventType: DiaryViewerEvent['eventType'], extra: Partial<DiaryViewerEvent> = {}): DiaryViewerEvent => ({
  id: String(offset), createdAt: date(offset), eventType, deviceType: 'desktop',
  durationMs: null, pageNumber: null, scrollDepth: null, recordedIpHash: null, pdfRevisionFingerprint: 'current', ...extra,
})

describe('quote Job Diary activity', () => {
  it('records the first open and every engagement transition in between polls', () => {
    const notes = quoteDiaryEvents({ ...matchingRevision, revisionAt: date(0), from: date(0), until: date(90), forwardingSuspected: false, events: [
      event(5, 'open'), event(33, 'scroll', { scrollDepth: 40 }),
      event(44, 'close', { durationMs: 33000 }), event(50, 'open'), event(55, 'open'),
    ] })
    expect(notes.map(note => note.label)).toEqual(['First open', 'Cold', 'Warm', 'Hot'])
    expect(notes[3].reason).toMatch(/33 seconds.*40%/)
  })

  it('ages without a viewer event and records reopening even in the same poll', () => {
    const options = { ...matchingRevision, revisionAt: date(0), from: date(day), until: date(4 * day), forwardingSuspected: false }
    expect(quoteDiaryEvents({ ...options, events: [] }).map(note => note.label)).toEqual(['Dead'])
    expect(quoteDiaryEvents({ ...options, events: [event(3 * day + 2, 'open')] }).map(note => note.label))
      .toEqual(['Dead', 'First open', 'Cold'])
  })

  it('baselines historical activity and ignores events from a previous revision', () => {
    const previous = [event(10, 'open'), event(20, 'scroll', { scrollDepth: 35 })]
    expect(quoteDiaryEvents({ ...matchingRevision, revisionAt: date(0), from: date(30), until: date(90), forwardingSuspected: false, events: previous })).toEqual([])
    const lateOldTab = event(65, 'close', { durationMs: 90_000, pdfRevisionFingerprint: 'previous' })
    const unboundLegacyTab = event(70, 'download', { pdfRevisionFingerprint: null })
    expect(quoteDiaryEvents({ ...matchingRevision, revisionAt: date(30), from: date(30), until: date(90), forwardingSuspected: false, events: [...previous, event(60, 'open'), lateOldTab, unboundLegacyTab] })
      .map(note => note.label)).toEqual(['First open', 'Cold'])
  })

  it('uses recorded signals for secondary Hot reasons', () => {
    const options = { ...matchingRevision, revisionAt: date(0), from: date(0), until: date(90), forwardingSuspected: true }
    const open = event(5, 'open', { recordedIpHash: 'first' })
    expect(quoteDiaryEvents({ ...options, events: [open, event(10, 'download')] }).at(-1)?.reason).toMatch(/downloaded/)
    expect(quoteDiaryEvents({ ...options, events: [open, event(10, 'open', { recordedIpHash: 'second' })] }).at(-1)?.reason).toMatch(/may have been shared/)
  })

  it('records suspected forwarding once even when the quote is already Hot', () => {
    const options = { ...matchingRevision, revisionAt: date(0), from: date(0), until: date(90), forwardingSuspected: true }
    const events = [event(4, 'open', { recordedIpHash: 'one' }), event(5, 'download'),
      event(12, 'open', { recordedIpHash: 'two' }), event(15, 'open', { recordedIpHash: 'three' })]
    const notes = quoteDiaryEvents({ ...options, events })
    expect(notes.map(note => note.label)).toEqual(['First open', 'Cold', 'Hot', 'Suspected forwarding'])
    expect(notes[3]).toMatchObject({ at: date(12), reason: expect.stringContaining('may have been shared') })
    expect(quoteDiaryEvents({ ...options, events, from: date(13) })).toEqual([])
    expect(quoteDiaryEvents({ ...options, events, forwardingSuspected: false }).map(note => note.label)).not.toContain('Suspected forwarding')
  })

  it('snapshots active time by page at each status change and distinguishes missing timing', () => {
    const options = { ...matchingRevision, revisionAt: date(0), from: date(0), until: date(90), forwardingSuspected: false }
    const notes = quoteDiaryEvents({ ...options, events: [
      event(2, 'open'), event(3, 'page_view', { pageNumber: 2 }),
      event(4, 'page_view', { pageNumber: 1, durationMs: 4000 }), event(5, 'page_view', { pageNumber: 1, durationMs: 8000 }),
      event(6, 'scroll', { scrollDepth: 40 }), event(7, 'page_view', { pageNumber: 2, durationMs: 800 }),
      event(8, 'download'), event(9, 'page_view', { pageNumber: 3, durationMs: 8000 }),
    ] })
    expect(notes[1].reason).toContain('No page views recorded yet.')
    expect(notes[2].reason).toContain('Pages viewed (active time): p1 12s, p2 (time not recorded).')
    expect(notes[3].reason).toContain('Pages viewed (active time): p1 12s, p2 <1s.')
    expect(notes[3].reason).not.toContain('p3')
  })
})
