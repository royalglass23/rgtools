'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import type { Board6PublicationMeta } from '@/modules/kanban/board6-publication'
import { DataPanel, FeedbackState, PageHeader } from '@/components/precision-ui/PrecisionUI'
import { CATEGORIES, EVIDENCE_BASES, OUTCOMES, canConfirm, canKeepUnknown, currentReviewValues,
  emptyReviewValues, hasLegacyEntry, type DecisionAction, type LossReviewCase,
  type LossReviewValues, type SaveDecisionInput } from './domain'
import { LossReviewSourceRefresh } from './LossReviewSourceRefresh'
import styles from './LossReview.module.css'

export type SaveLossReviewResult = { ok: true; revision: number } | { ok: false; error: string }
const labels: [keyof LossReviewValues, string][] = [
  ['outcome', 'Review outcome'], ['clientReason', 'Client reason'], ['internalReason', 'Internal decline reason'],
  ['explanation', 'Short explanation'], ['evidenceBasis', 'Evidence basis'], ['sourceAndDate', 'Source and evidence date'],
  ['reviewerAndDate', 'Reviewed by / date'], ['nextCheck', 'Next check'],
]

function localTime(value: string) {
  const date = new Date(value)
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Auckland' }).format(date) + ' NZ time'
    : value
}

function ReviewValues({ values, pending = false }: { values: LossReviewValues; pending?: boolean }) {
  return <dl className={styles.values}>{labels.map(([key, label]) => <div key={key} className={styles.valuePair}>
    <dt>{label}</dt><dd>{key === 'reviewerAndDate' && pending ? 'Recorded from your signed-in account when saved' : values[key] || 'Not supplied'}</dd>
  </div>)}</dl>
}

function ImportedValues({ values }: { values: Record<string, unknown> }) {
  return <dl className={styles.values}>{labels.map(([key, label]) => {
    const raw = values[key]
    return <div key={key} className={styles.valuePair}><dt>{label}</dt><dd>{raw === undefined || raw === null || raw === '' ? 'Not supplied' : typeof raw === 'string' ? raw : JSON.stringify(raw)}</dd></div>
  })}</dl>
}

export function LossReviewDetail({ reviewCase, saveAction, backHref, source = null, readSourceVersion }: {
  reviewCase: LossReviewCase;
  saveAction: (input: SaveDecisionInput) => Promise<SaveLossReviewResult>;
  backHref: string;
  source?: Board6PublicationMeta | null;
  readSourceVersion?: () => Promise<string | null>;
}) {
  const router = useRouter()
  const current = currentReviewValues(reviewCase)
  const [action, setAction] = useState<DecisionAction | null>(null)
  const [draft, setDraft] = useState<LossReviewValues>(emptyReviewValues)
  const [evidenceIds, setEvidenceIds] = useState<string[]>([])
  const [explanation, setExplanation] = useState('')
  const [acknowledged, setAcknowledged] = useState(false)
  const [preview, setPreview] = useState(false)
  const [requestId, setRequestId] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [savedRevision, setSavedRevision] = useState<number | null>(null)
  const [editingCase, setEditingCase] = useState<LossReviewCase | null>(null)
  const waitingForSaved = savedRevision !== null && reviewCase.revision < savedRevision
  const protectedEntry = reviewCase.decision || hasLegacyEntry(reviewCase.legacy)
  const title = action === 'confirm' ? 'Confirm suggestion' : action === 'correct' ? 'Correct review' : 'Keep reason Unknown'

  function begin(nextAction: DecisionAction) {
    let values = current
    if (nextAction === 'confirm' && reviewCase.suggestion) values = reviewCase.suggestion
    if (nextAction === 'correct' && !protectedEntry && reviewCase.suggestion) values = reviewCase.suggestion
    if (nextAction === 'keep_unknown') {
      const supported = current.outcome === 'Unknown' && ['No response', 'On hold'].includes(reviewCase.suggestion?.outcome ?? '')
        ? reviewCase.suggestion! : current
      values = { ...supported, clientReason: 'Unknown', internalReason: '' }
    }
    setDraft({ ...values, reviewerAndDate: '' })
    setEditingCase(structuredClone(reviewCase))
    setAction(nextAction)
    setEvidenceIds(reviewCase.evidence.map(item => item.sourceId))
    setExplanation('')
    setAcknowledged(false)
    setPreview(false)
    setError('')
    setRequestId(crypto.randomUUID())
  }

  function change<K extends keyof LossReviewValues>(key: K, value: LossReviewValues[K]) {
    setDraft(previous => ({ ...previous, [key]: value }))
    setRequestId(crypto.randomUUID())
    setError('')
  }

  function toggleEvidence(id: string, checked: boolean) {
    const selected = checked ? [...evidenceIds, id] : evidenceIds.filter(item => item !== id)
    setEvidenceIds(selected)
    const sourceAndDate = (editingCase ?? reviewCase).evidence.filter(item => selected.includes(item.sourceId))
      .map(item => `${item.sourceId} / ${item.evidenceDate ?? 'date unavailable'}`).join('; ')
    change('sourceAndDate', sourceAndDate)
  }

  const proposedValues = action === 'keep_unknown' ? { ...draft, explanation } : draft

  async function save() {
    if (!action || pending || !preview) return
    setPending(true)
    setError('')
    try {
      const original = editingCase ?? reviewCase
      const result = await saveAction({ jobUuid: original.jobUuid, expectedRevision: original.revision,
        expectedSnapshotId: original.snapshotId, requestId, action,
        values: { ...proposedValues, reviewerAndDate: '' }, evidenceIds,
        explanation, acknowledgedEvidence: acknowledged })
      if (!result.ok) { setError(result.error); return }
      setSavedRevision(result.revision)
      setAction(null)
      router.refresh()
    } catch {
      setError('The save could not be confirmed. Your draft is retained. Retry without changing it, or reload to check the latest decision.')
    } finally { setPending(false) }
  }

  return <div className={styles.page}>
    <Link href={backHref}>Back to Loss review</Link>
    <PageHeader title={`Loss review · ${reviewCase.jobNumber}`} />
    <div className={styles.source}>
      {(reviewCase.customer || reviewCase.site) && <p>{[reviewCase.customer, reviewCase.site].filter(Boolean).join(' · ')}</p>}
      <p>Reminders on hold</p>
      {source && <>
        <p>Publisher: Kanban bot · Board 6</p>
        <p>Latest stored source cutoff: {source.sourceAsOf} · Board date: {source.boardDate}</p>
        <p>Generated: {localTime(source.generatedAt)} · Received: {localTime(source.receivedAt)}</p>
        <p>Coverage: {source.coverage}</p>
        <p>Stored publication: {source.publicationId}</p>
      </>}
      <p>{reviewCase.sourceKind === 'kanban-bot' ? 'Kanban evidence source' : 'Saved import source'} as of {reviewCase.sourceAsOf} · {reviewCase.coverage}</p>
      <p>{reviewCase.sourceKind === 'kanban-bot' ? 'Publication' : 'Packet'} generated: {reviewCase.generatedAt ? localTime(reviewCase.generatedAt) : 'Not supplied'} · {reviewCase.sourceKind === 'kanban-bot' ? 'Received' : 'Imported'}: {localTime(reviewCase.publicationReceivedAt ?? reviewCase.importedAt)}</p>
      {reviewCase.publicationId && <p>Evidence publication: {reviewCase.publicationId}</p>}
      <p>Snapshot reference: {reviewCase.snapshotId}</p>
      {reviewCase.inLatestPublication === false && <p>Outside latest Kanban publication — history retained</p>}
      {readSourceVersion && <LossReviewSourceRefresh publicationId={source?.publicationId ?? null} hasDraft={action !== null || pending || waitingForSaved} readVersion={readSourceVersion} />}
    </div>
    {reviewCase.needsRereview && <p className={styles.notice}>New evidence needs review. The existing staff decision is retained.</p>}
    {reviewCase.legacyConflict && <DataPanel title="Staff entry reconciliation">
      <p className={styles.notice}>This import contains a different staff entry. The original values are preserved. Use Correct after comparing both entries.</p>
      <div className={styles.comparison}><section aria-label="Original staff entry"><h3>Original staff entry</h3><ImportedValues values={reviewCase.legacy} /></section><section aria-label="Incoming staff entry"><h3>Incoming staff entry</h3><ImportedValues values={reviewCase.incomingLegacy} /></section></div>
    </DataPanel>}
    <div className={styles.comparison}>
      <DataPanel title="Saved staff decision">
        {reviewCase.decision ? <><p>{reviewCase.reviewState} · {reviewCase.decision.reviewerName} · {localTime(reviewCase.decision.reviewedAt)}</p><ReviewValues values={reviewCase.decision.values} /></>
          : <><p className={styles.notice}>{hasLegacyEntry(reviewCase.legacy) ? 'Existing staff entry — verification pending' : 'No confirmed decision'}</p><ImportedValues values={reviewCase.legacy} /></>}
      </DataPanel>
      <DataPanel title="Unreviewed suggestion">
        {reviewCase.suggestion ? <ReviewValues values={reviewCase.suggestion} pending /> : <p>No supported suggestion. The reason remains Unknown.</p>}
        {reviewCase.uncertainty.length > 0 && <ul>{reviewCase.uncertainty.map((text, index) => <li key={index}>{text}</li>)}</ul>}
      </DataPanel>
    </div>
    <DataPanel title="Evidence">
      {reviewCase.evidence.length === 0 ? <p>No source bodies were supplied. Keep Unknown when the reason cannot be established.</p> : <ul className={styles.evidence}>{reviewCase.evidence.map(item => <li key={item.sourceId}>
        <strong>{item.sourceId}</strong>{item.synthetic && <span className={styles.secondary}> · Synthetic example</span>}
        <dl className={styles.values}><div className={styles.valuePair}><dt>Evidence date</dt><dd>{item.evidenceDate ?? 'Not supplied'}</dd></div><div className={styles.valuePair}><dt>Evidence basis</dt><dd>{item.basis}</dd></div><div className={styles.valuePair}><dt>Source reference</dt><dd>{item.sourceReference ?? 'Not supplied'}</dd></div></dl>
        <p className={styles.excerpt}>{item.text?.trim() ? item.text : 'Original source body unavailable.'}</p>
      </li>)}</ul>}
    </DataPanel>
    <DataPanel title="Human review">
      <p className={styles.secondary}>Save records a decision in RGTools only. It does not change ServiceM8 or release reminders.</p>
      {savedRevision !== null && <p role="status">Decision saved.{waitingForSaved ? ' Loading the updated decision.' : ''}</p>}
      {error && <FeedbackState tone="error">{error}</FeedbackState>}
      {!action ? <>
        <div className={styles.actions}>
          <button type="button" disabled={!canConfirm(reviewCase) || waitingForSaved} onClick={() => begin('confirm')}>Confirm</button>
          <button type="button" disabled={waitingForSaved} onClick={() => begin('correct')}>Correct</button>
          <button type="button" disabled={!canKeepUnknown(reviewCase) || waitingForSaved} onClick={() => begin('keep_unknown')}>Keep Unknown</button>
        </div>
        {!canConfirm(reviewCase) && <p className={styles.secondary}>Confirm requires a supported suggestion and available evidence. Use Correct to reconcile or change an existing entry.</p>}
        {!canKeepUnknown(reviewCase) && <p className={styles.secondary}>Keep Unknown cannot clear an existing staff reason or outcome. Use Correct for a deliberate change.</p>}
      </> : <div className={styles.editor}>
        <h3>{title}</h3>
        {editingCase && (editingCase.revision !== reviewCase.revision || editingCase.snapshotId !== reviewCase.snapshotId) && <p className={styles.notice}>The saved decision or evidence changed while you were editing. Your draft is retained; saving will require reconciliation with the latest review.</p>}
        {!preview ? <>
          <fieldset className={styles.fields} disabled={pending}>
            <legend>Decision fields</legend>
            <label>Review outcome<select value={draft.outcome} disabled={action !== 'correct'} onChange={event => change('outcome', event.target.value as LossReviewValues['outcome'])}>{OUTCOMES.map(outcome => <option key={outcome}>{outcome}</option>)}</select></label>
            <label>Client reason<select value={draft.clientReason} disabled={action !== 'correct'} onChange={event => change('clientReason', event.target.value)}>{[...CATEGORIES, 'Unknown', 'Not applicable', ...(![...CATEGORIES, 'Unknown', 'Not applicable'].includes(draft.clientReason) ? [draft.clientReason] : [])].map(reason => <option key={reason}>{reason}</option>)}</select></label>
            <label>Internal decline reason<input value={draft.internalReason} readOnly={action !== 'correct'} onChange={event => change('internalReason', event.target.value)} /></label>
            <label>Evidence basis<select value={draft.evidenceBasis} disabled={action !== 'correct'} onChange={event => change('evidenceBasis', event.target.value as LossReviewValues['evidenceBasis'])}>{EVIDENCE_BASES.map(basis => <option key={basis}>{basis}</option>)}</select></label>
            {action !== 'keep_unknown' && <label className={styles.wide}>Short explanation<textarea value={draft.explanation} readOnly={action !== 'correct'} onChange={event => change('explanation', event.target.value)} rows={3} /></label>}
            <label className={styles.wide}>Source and evidence date<input value={draft.sourceAndDate} readOnly={action !== 'correct'} onChange={event => change('sourceAndDate', event.target.value)} /></label>
            {['No response', 'On hold'].includes(draft.outcome) && <label>Next check<input type="date" value={draft.nextCheck ?? ''} onChange={event => change('nextCheck', event.target.value || null)} /><span className={styles.secondary}>Review information only; no reminder is scheduled.</span></label>}
          </fieldset>
          {(editingCase ?? reviewCase).evidence.length > 0 && <fieldset className={styles.fields}><legend>Evidence reviewed</legend>{(editingCase ?? reviewCase).evidence.map(item => <label key={item.sourceId} className={styles.checkbox}><input type="checkbox" checked={evidenceIds.includes(item.sourceId)} onChange={event => toggleEvidence(item.sourceId, event.target.checked)} />{item.sourceId} · {item.evidenceDate ?? 'date unavailable'}</label>)}</fieldset>}
          {action !== 'confirm' && <label> {action === 'keep_unknown' ? 'Why keep Unknown' : 'Correction explanation'}<textarea value={explanation} onChange={event => { setExplanation(event.target.value); setRequestId(crypto.randomUUID()) }} rows={3} /></label>}
          <label className={styles.checkbox}><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />I checked the source attribution, context and interpretation.</label>
          <div className={styles.actions}><button type="button" onClick={() => setPreview(true)}>Review changes</button><button type="button" onClick={() => { setAction(null); setError('') }}>Cancel</button></div>
        </> : <>
          <div className={styles.comparison}><section aria-label="Before"><h3>Before</h3><ReviewValues values={currentReviewValues(editingCase ?? reviewCase)} /></section><section aria-label="After"><h3>After</h3><ReviewValues values={proposedValues} pending /></section></div>
          <p>Evidence selected: {evidenceIds.join(', ') || 'None'}</p>
          {explanation && <p>{action === 'keep_unknown' ? 'Why keep Unknown' : 'Correction explanation'}: {explanation}</p>}
          {!acknowledged && proposedValues.outcome !== 'Unknown' && <p className={styles.notice}>Check the evidence attribution and context before saving.</p>}
          <div className={styles.actions}><button type="button" disabled={pending || (!acknowledged && proposedValues.outcome !== 'Unknown')} onClick={save}>{pending ? 'Saving…' : 'Save decision'}</button><button type="button" disabled={pending} onClick={() => setPreview(false)}>Back to fields</button><button type="button" disabled={pending} onClick={() => { setAction(null); setError('') }}>Cancel</button></div>
        </>}
      </div>}
    </DataPanel>
    <DataPanel title="Decision history">
      {reviewCase.decision && hasLegacyEntry(reviewCase.legacy) && <section aria-label="Imported staff baseline">
        <h3>Imported staff baseline</h3>
        <p className={styles.notice}>Existing staff entry — verification pending. These are the original imported values; later RGTools reviews do not authenticate this baseline.</p>
        <ImportedValues values={reviewCase.legacy} />
      </section>}
      {reviewCase.history.length === 0 ? <p>No RGTools human decisions recorded yet. Imported staff values above are preserved.</p> : <ol className={styles.history}>{reviewCase.history.map(decision => <li key={decision.id}>
        <strong>Revision {decision.revision} · {decision.action === 'keep_unknown' ? 'Keep Unknown' : decision.action === 'confirm' ? 'Confirm' : 'Correct'}</strong>
        <p>{decision.reviewerName} · {localTime(decision.reviewedAt)}</p><ReviewValues values={decision.values} />
        {decision.explanation && <p>{decision.explanation}</p>}<p className={styles.secondary}>Evidence: {decision.evidenceIds.join(', ') || 'None'} · Snapshot {decision.snapshotId}</p>
      </li>)}</ol>}
    </DataPanel>
  </div>
}
