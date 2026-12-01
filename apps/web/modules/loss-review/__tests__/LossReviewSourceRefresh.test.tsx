import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LossReviewSourceRefresh } from '../LossReviewSourceRefresh'
import { LossReviewList } from '../LossReviewList'
import { LossReviewDetail } from '../LossReviewDetail'
import { reviewFixture } from './ui-fixtures'

const navigation = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: navigation.refresh }) }))

beforeEach(() => { vi.resetAllMocks(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('Loss review source freshness', () => {
  const source = { publicationId: 'fictional-publication', boardDate: '2026-12-01', sourceAsOf: '2026-12-01T00:00:00Z', generatedAt: '2026-12-01T00:01:00Z', receivedAt: '2026-12-01T00:02:00Z', coverage: 'Fictional complete Board 6', caseCount: 1, displayCount: 1 }
  it('shows the stored publisher, cutoff, receipt, coverage and retained history on the queue', () => {
    render(<LossReviewList rows={[reviewFixture({ sourceKind: 'kanban-bot', inLatestPublication: false })]} source={source} />)
    expect(screen.getByText('Publisher: Kanban bot · Board 6')).toBeVisible()
    expect(screen.getByText(`Source cutoff: ${source.sourceAsOf} · Board date: ${source.boardDate}`)).toBeVisible()
    expect(screen.getByText(/Generated:.*Received:/)).toBeVisible()
    expect(screen.getByText(`Coverage: ${source.coverage}`)).toBeVisible()
    expect(screen.getByText(`Stored publication: ${source.publicationId}`)).toBeVisible()
    expect(screen.getByText('Outside latest Kanban publication — history retained')).toBeVisible()
  })

  it('retains the detail draft and performs no save when a newer stored publication arrives', async () => {
    const read = vi.fn().mockResolvedValue('new-publication')
    const save = vi.fn()
    render(<LossReviewDetail reviewCase={reviewFixture({ sourceKind: 'kanban-bot', publicationId: 'fictional-publication', inLatestPublication: false })} source={source} readSourceVersion={read} saveAction={save} backHref="/dashboard/loss-review" />)
    fireEvent.click(screen.getByRole('button', { name: 'Correct' }))
    fireEvent.change(screen.getByLabelText('Short explanation', { exact: true }), { target: { value: 'Retain my draft' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(screen.getByLabelText('Short explanation', { exact: true })).toHaveValue('Retain my draft')
    expect(screen.getByRole('status')).toHaveTextContent('Your review draft is retained')
    expect(screen.getByText('Publisher: Kanban bot · Board 6')).toBeVisible()
    expect(screen.getByText('Outside latest Kanban publication — history retained')).toBeVisible()
    expect(navigation.refresh).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(navigation.refresh).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
  })

  it('checks stored versions only while visible and refreshes when the publication changes', async () => {
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const read = vi.fn().mockResolvedValue('second')
    render(<LossReviewSourceRefresh publicationId="first" readVersion={read} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(read).not.toHaveBeenCalled()
    visible.mockReturnValue('visible')
    await act(async () => { fireEvent(document, new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledOnce()
    expect(navigation.refresh).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('defers a changed source while a review is active, then applies it once the draft is closed', async () => {
    const read = vi.fn().mockResolvedValue('second')
    const view = render(<LossReviewSourceRefresh publicationId="first" hasDraft readVersion={read} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(navigation.refresh).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('Your review draft is retained')
    view.rerender(<LossReviewSourceRefresh publicationId="first" hasDraft={false} readVersion={read} />)
    expect(navigation.refresh).toHaveBeenCalledOnce()
    view.rerender(<LossReviewSourceRefresh publicationId="second" readVersion={read} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(navigation.refresh).toHaveBeenCalledOnce()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('protects a draft started while a version check is in flight and ignores replies after unmount', async () => {
    let release!: (value: string) => void
    const read = vi.fn().mockReturnValue(new Promise(resolve => { release = resolve }))
    const view = render(<LossReviewSourceRefresh publicationId="first" readVersion={read} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    view.rerender(<LossReviewSourceRefresh publicationId="first" hasDraft readVersion={read} />)
    await act(async () => { release('second') })
    expect(navigation.refresh).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('Your review draft is retained')
    view.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(read).toHaveBeenCalledOnce()
  })

  it('keeps current rows after a check failure and discovers the first publication on a later check', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce(null).mockResolvedValue('first')
    render(<LossReviewSourceRefresh publicationId={null} readVersion={read} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(navigation.refresh).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(navigation.refresh).toHaveBeenCalledOnce()
  })

  it('ignores an unfinished check after unmount and avoids overlapping checks', async () => {
    let release!: (value: string) => void
    const read = vi.fn().mockReturnValue(new Promise(resolve => { release = resolve }))
    const view = render(<LossReviewSourceRefresh publicationId="first" readVersion={read} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000) })
    expect(read).toHaveBeenCalledOnce()
    view.unmount()
    await act(async () => { release('second'); await vi.advanceTimersByTimeAsync(60_000) })
    expect(read).toHaveBeenCalledOnce()
    expect(navigation.refresh).not.toHaveBeenCalled()
  })
})
