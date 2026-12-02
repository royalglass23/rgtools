import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { LossReviewList, parseLossReviewQuery } from '../LossReviewList'
import { LossReviewDetail } from '../LossReviewDetail'
import { reviewFixture, unknownValues } from './ui-fixtures'

const navigation = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: navigation.refresh }) }))

describe('Loss review queue', () => {
  it('uses the ten Board 6 columns in their original order and preserves saved display values', () => {
    render(<LossReviewList rows={[reviewFixture({ board6: { sourceAsOf: '2026-11-25', cells: ['TEST410-001', 'Board customer', 'Board address', '$1,234', '24 Nov', '12 d open · 3 notes · rec n/a', 'C 0 / E 1 / S n/a', 'C 2 / E 3 / S n/a', 'Recorded source reason', 'Source review required'] } })]} />)
    expect(screen.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Job#', 'Customer', 'Address', 'Value', 'Lost on', 'Admin effort', 'Customer contacts', 'Our contacts', 'Recorded reason / evidence', 'Review step'])
    const cells = within(screen.getByRole('row', { name: /TEST410-001/ })).getAllByRole('cell')
    expect(cells.slice(0, 8).map(cell => cell.textContent)).toEqual(['TEST410-001', 'Board customer', 'Board address', '$1,234', '24 Nov', '12 d open · 3 notes · rec n/a', 'C 0 / E 1 / S n/a', 'C 2 / E 3 / S n/a'])
    expect(cells[8]).toHaveTextContent('Recorded source reason')
    expect(cells[8]).toHaveTextContent('Unreviewed suggestion')
    expect(cells[8]).toHaveTextContent('No confirmed decision')
    expect(cells[9]).toHaveTextContent('Source review required')
    expect(within(cells[9]).getByRole('link', { name: 'Review TEST410-001' })).toBeVisible()
  })

  it('separates an unreviewed suggestion from human confirmation and shows its source date', () => {
    render(<LossReviewList rows={[reviewFixture()]} />)
    const row = screen.getByRole('row', { name: /TEST410-001/ })
    expect(within(row).getByText('Price / budget')).toBeVisible()
    expect(within(row).getByText('No confirmed decision')).toBeVisible()
    expect(within(row).getByText(/synthetic-note-1.*2026-11-24/)).toBeVisible()
    expect(screen.getByText('Reminders on hold')).toBeVisible()
    expect(within(row).getByText('Suggested reason', { exact: true })).toBeVisible()
    expect(within(row).getByText('Confirmed reason', { exact: true })).toBeVisible()
    expect(within(row).getAllByText('Not supplied')).toHaveLength(6)
  })

  it('searches saved Board 6 customer/address and renders its recorded evidence as unconfirmed text', () => {
    const sourceText = '<script>fictional recorded note</script>'
    const { container } = render(<LossReviewList rows={[reviewFixture({ board6: { sourceAsOf: '2026-11-25', cells: ['TEST410-001', 'Board customer', 'Board address', '$0', '24 Nov', 'n/a', 'C 0 / E 0 / S n/a', 'n/a', sourceText, 'Review source'] } })]} searchParams={{ q: 'Board address' }} />)
    expect(screen.getByRole('row', { name: /TEST410-001/ })).toBeVisible()
    expect(screen.getByText('$0', { exact: true })).toBeVisible()
    expect(screen.getByText(sourceText, { exact: true })).toBeVisible()
    expect(screen.getByText('Source entry — verification pending')).toBeVisible()
    expect(screen.getByText('No confirmed decision')).toBeVisible()
    expect(container.querySelector('script')).toBeNull()
  })

  it('retains filters and page size in job links and follows the Work Orders pagination choices', () => {
    const rows = Array.from({ length: 6 }, (_, index) => reviewFixture({ jobUuid: `41000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, jobNumber: `TEST410-${index + 1}` }))
    render(<LossReviewList rows={rows} searchParams={{ q: 'TEST410', reviewState: 'Needs review', pageSize: '5', page: '2' }} />)
    expect(screen.getByText('Page 2 of 2')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Review TEST410-6' })).toHaveAttribute('href', '/dashboard/loss-review/41000000-0000-4000-8000-000000000006?q=TEST410&reviewState=Needs+review&outcome=&page=2&pageSize=5')
    expect(within(screen.getByLabelText('Page size', { exact: true })).getAllByRole('option').map(option => option.textContent)).toEqual(['5', '10', '20', '50'])
    expect(screen.queryByRole('button', { name: /refresh|send/i })).not.toBeInTheDocument()
  })

  it('normalizes unknown query values without accepting an external return destination', () => {
    expect(parseLossReviewQuery({ q: ' job ', page: '-3', pageSize: '1000', reviewState: 'invented', outcome: 'won', returnTo: 'https://example.test' }))
      .toEqual({ q: 'job', page: 1, pageSize: 5, reviewState: '', outcome: '' })
  })
})

describe('Loss review human decision', () => {
  it('requires evidence review and a before/after preview before confirming a suggestion', async () => {
    const save = vi.fn().mockResolvedValue({ ok: true, revision: 1 })
    const user = userEvent.setup()
    render(<LossReviewDetail reviewCase={reviewFixture()} saveAction={save} backHref="/dashboard/loss-review?pageSize=10" />)
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByText('2026-11-24', { exact: true })).toBeVisible()
    expect(screen.getByText(/Evidence authenticity needs human review/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(save).not.toHaveBeenCalled()
    await user.click(screen.getByLabelText('I checked the source attribution, context and interpretation.'))
    await user.click(screen.getByRole('button', { name: 'Review changes' }))
    expect(screen.getByRole('region', { name: 'Before' })).toBeVisible()
    expect(screen.getByRole('region', { name: 'After' })).toBeVisible()
    expect(save).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Save decision' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ action: 'confirm', expectedRevision: 0,
      expectedSnapshotId: '41000000-0000-4000-8000-000000000010',
      values: expect.objectContaining({ clientReason: 'Price / budget', reviewerAndDate: '' }),
      evidenceIds: ['synthetic-note-1'], acknowledgedEvidence: true }))
    expect(await screen.findByRole('status')).toHaveTextContent('Decision saved')
  })

  it('keeps the original revision and evidence snapshot when new props arrive during an edit', async () => {
    const save = vi.fn().mockResolvedValue({ ok: false, error: 'This review changed. Reload the job before saving.' })
    const user = userEvent.setup()
    const original = reviewFixture()
    const view = render(<LossReviewDetail reviewCase={original} saveAction={save} backHref="/dashboard/loss-review" />)
    await user.click(screen.getByRole('button', { name: 'Correct' }))
    await user.clear(screen.getByLabelText('Short explanation', { exact: true }))
    await user.type(screen.getByLabelText('Short explanation', { exact: true }), 'Keep this unsaved explanation')
    view.rerender(<LossReviewDetail reviewCase={reviewFixture({ revision: 1, snapshotId: '41000000-0000-4000-8000-000000000099' })} saveAction={save} backHref="/dashboard/loss-review" />)
    expect(screen.getByLabelText('Short explanation', { exact: true })).toHaveValue('Keep this unsaved explanation')
    await user.click(screen.getByLabelText('I checked the source attribution, context and interpretation.'))
    await user.click(screen.getByRole('button', { name: 'Review changes' }))
    await user.click(screen.getByRole('button', { name: 'Save decision' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 0, expectedSnapshotId: original.snapshotId }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This review changed')
    await user.click(screen.getByRole('button', { name: 'Back to fields' }))
    expect(screen.getByLabelText('Short explanation', { exact: true })).toHaveValue('Keep this unsaved explanation')
  })

  it('preserves a known staff decision and starts correction from its values', async () => {
    const save = vi.fn()
    const user = userEvent.setup()
    render(<LossReviewDetail reviewCase={reviewFixture({ legacy: { ...unknownValues, outcome: 'Lost', clientReason: 'Lead time / availability', explanation: 'Existing staff decision', reviewerAndDate: 'Original reviewer / 2026-11-20' }, reviewState: 'Existing entry needs reconciliation' })} saveAction={save} backHref="/dashboard/loss-review" />)
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Keep Unknown' })).toBeDisabled()
    expect(screen.getByText('Original reviewer / 2026-11-20')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Correct' }))
    expect(screen.getByLabelText('Client reason', { exact: true })).toHaveValue('Lead time / availability')
    expect(screen.getByLabelText('Short explanation', { exact: true })).toHaveValue('Existing staff decision')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(save).not.toHaveBeenCalled()
  })

  it('records reviewed Unknown with the human explanation and without invented evidence', async () => {
    const save = vi.fn().mockResolvedValue({ ok: true, revision: 1 })
    const user = userEvent.setup()
    render(<LossReviewDetail reviewCase={reviewFixture({ suggestion: null, evidence: [] })} saveAction={save} backHref="/dashboard/loss-review" />)
    await user.click(screen.getByRole('button', { name: 'Keep Unknown' }))
    await user.type(screen.getByLabelText('Why keep Unknown', { exact: true }), 'The original source body is unavailable.')
    await user.click(screen.getByRole('button', { name: 'Review changes' }))
    await user.click(screen.getByRole('button', { name: 'Save decision' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ action: 'keep_unknown', evidenceIds: [], acknowledgedEvidence: false,
      explanation: 'The original source body is unavailable.',
      values: { ...unknownValues, explanation: 'The original source body is unavailable.' } }))
  })

  it('shows both preserved and divergent imported entries for explicit reconciliation', () => {
    render(<LossReviewDetail reviewCase={reviewFixture({ legacyConflict: true,
      legacy: { ...unknownValues, clientReason: 'Price / budget', reviewerAndDate: 'Earlier staff / 2026-11-20' },
      incomingLegacy: { ...unknownValues, clientReason: 'Chose another supplier', reviewerAndDate: 'Later staff / 2026-11-23' } })}
      saveAction={vi.fn()} backHref="/dashboard/loss-review" />)
    expect(within(screen.getByRole('region', { name: 'Original staff entry' })).getByText('Price / budget')).toBeVisible()
    expect(within(screen.getByRole('region', { name: 'Incoming staff entry' })).getByText('Chose another supplier')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Keep Unknown' })).toBeDisabled()
  })

  it('keeps the imported staff baseline and attribution visible after an RGTools correction', () => {
    const correction = {
      id: '41000000-0000-4000-8000-000000000050', revision: 1, action: 'correct' as const,
      values: { ...unknownValues, outcome: 'Lost' as const, clientReason: 'Chose another supplier',
        explanation: 'New source establishes supplier selection.', evidenceBasis: 'Client-confirmed' as const,
        sourceAndDate: 'synthetic-note-2 / 2026-11-30', reviewerAndDate: 'RGTools reviewer / 2026-12-01' },
      evidenceIds: ['synthetic-note-2'], explanation: 'Corrected after reviewing the additional source.',
      actorId: '41000000-0000-4000-8000-000000000060', reviewerName: 'RGTools reviewer',
      reviewedAt: '2026-12-01T01:00:00.000Z', snapshotId: '41000000-0000-4000-8000-000000000010',
    }
    render(<LossReviewDetail reviewCase={reviewFixture({
      legacy: { ...unknownValues, outcome: 'Lost', clientReason: 'Lead time / availability',
        explanation: 'The original timing explanation.', reviewerAndDate: 'Original reviewer / 2026-11-20' },
      decision: correction, history: [correction], revision: 1, reviewState: 'Confirmed',
    })} saveAction={vi.fn()} backHref="/dashboard/loss-review" />)
    const baseline = screen.getByRole('region', { name: 'Imported staff baseline' })
    expect(within(baseline).getByText('Lead time / availability')).toBeVisible()
    expect(within(baseline).getByText('Original reviewer / 2026-11-20')).toBeVisible()
    expect(within(baseline).getByText(/verification pending/)).toBeVisible()
    expect(within(screen.getByRole('region', { name: 'Saved staff decision' })).getByText('Chose another supplier')).toBeVisible()
  })
})
