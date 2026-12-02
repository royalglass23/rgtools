import Link from 'next/link'
import { PageHeader, DataPanel, TableShell, FeedbackState } from '@/components/precision-ui/PrecisionUI'
import { PaginationBar } from '@/components/pagination/PaginationBar'
import type { LossReviewCase } from './domain'
import type { Board6PublicationMeta } from '@/modules/kanban/board6-publication'
import { BOARD6_COLUMNS } from './board6'
import { LossReviewSourceRefresh } from './LossReviewSourceRefresh'
import styles from './LossReview.module.css'

type Params = Record<string, string | string[] | undefined>
const REVIEW_STATES = ['Needs review', 'Existing entry needs reconciliation', 'Confirmed', 'Reviewed — Unknown']
const REVIEW_OUTCOMES = ['Lost', 'On hold', 'No response', 'RG declined / no quote', 'Unknown']
const PAGE_SIZES = [5, 10, 20, 50]
const BASE_PATH = '/dashboard/loss-review'
const value = (params: Params, key: string) => typeof params[key] === 'string' ? params[key] as string : ''

export function parseLossReviewQuery(params: Params = {}) {
  const size = Number(value(params, 'pageSize'))
  return {
    q: value(params, 'q').trim().slice(0, 100),
    reviewState: REVIEW_STATES.includes(value(params, 'reviewState')) ? value(params, 'reviewState') : '',
    outcome: REVIEW_OUTCOMES.includes(value(params, 'outcome')) ? value(params, 'outcome') : '',
    page: Math.max(1, Math.min(10000, Number.parseInt(value(params, 'page'), 10) || 1)),
    pageSize: PAGE_SIZES.includes(size) ? size : 5,
  }
}

export function lossReviewQueryString(params: Params = {}) {
  const query = parseLossReviewQuery(params)
  return new URLSearchParams({ q: query.q, reviewState: query.reviewState, outcome: query.outcome,
    page: String(query.page), pageSize: String(query.pageSize) }).toString()
}

function savedOutcome(row: LossReviewCase) {
  const outcome = row.decision?.values.outcome ?? row.legacy.outcome
  return typeof outcome === 'string' ? outcome : 'Unknown'
}

function reason(values: { clientReason: string; internalReason: string; outcome: string }) {
  return values.outcome === 'RG declined / no quote' ? values.internalReason || 'Internal reason unknown' : values.clientReason
}

function reviewedTime(value: string) {
  const date = new Date(value)
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Auckland' }).format(date)
    : value
}

export function LossReviewList({ rows, searchParams = {}, loadFailed = false, source = null, readSourceVersion }: {
  rows: LossReviewCase[]; searchParams?: Params; loadFailed?: boolean;
  source?: Board6PublicationMeta | null; readSourceVersion?: () => Promise<string | null>;
}) {
  const query = parseLossReviewQuery(searchParams)
  const filtered = rows.filter(row => (!query.q || [row.jobNumber, row.customer, row.site, row.board6?.cells[1], row.board6?.cells[2]]
    .some(text => text?.toLocaleLowerCase().includes(query.q.toLocaleLowerCase()))) &&
    (!query.reviewState || row.reviewState === query.reviewState) && (!query.outcome || savedOutcome(row) === query.outcome))
  const pageCount = Math.max(1, Math.ceil(filtered.length / query.pageSize))
  const page = Math.min(query.page, pageCount)
  const current = { q: query.q, reviewState: query.reviewState, outcome: query.outcome,
    page: String(page), pageSize: String(query.pageSize) }
  const href = (update: Params = {}) => `${BASE_PATH}?${lossReviewQueryString({ ...current, ...update })}`
  const sources = [...new Set(rows.map(row => row.sourceAsOf))]
  const boardSources = [...new Set(rows.flatMap(row => row.board6 ? [row.board6.sourceAsOf] : []))]
  return <div className={styles.page}>
    <PageHeader title="Loss review" />
    <div className={styles.source}>
      <p>Reminders on hold</p>
      {source ? <>
        <p>Publisher: Kanban bot · Board 6</p>
        <p>Source cutoff: {source.sourceAsOf} · Board date: {source.boardDate}</p>
        <p>Generated: {reviewedTime(source.generatedAt)} NZ time · Received: {reviewedTime(source.receivedAt)} NZ time</p>
        <p>Coverage: {source.coverage}</p>
        <p>Stored publication: {source.publicationId}</p>
      </> : <>
        {!loadFailed && <p>No Kanban Board 6 publication received yet.</p>}
        {sources.length > 0 && <p>Saved source as of {sources.join(' · ')}</p>}
        {boardSources.length > 0 && <p>Saved Board 6 as of {boardSources.join(' · ')}</p>}
      </>}
      {readSourceVersion && <LossReviewSourceRefresh publicationId={source?.publicationId ?? null} readVersion={readSourceVersion} />}
      <p>Lost on, value, effort and contact counts are saved Board 6 observations. They do not confirm a loss reason.</p>
      <p>Review decisions stay in RGTools. ServiceM8 and reminders are unchanged.</p>
    </div>
    {loadFailed && <FeedbackState tone="error">Loss review could not load. Ask an administrator to check review storage.</FeedbackState>}
    <form className={styles.toolbar} action={BASE_PATH}>
      <label>Find a job<input type="search" name="q" defaultValue={query.q} maxLength={100} placeholder="Job, customer or site" /></label>
      <label>Review state<select name="reviewState" defaultValue={query.reviewState}><option value="">All review states</option>{REVIEW_STATES.map(state => <option key={state}>{state}</option>)}</select></label>
      <label>Review outcome<select name="outcome" defaultValue={query.outcome}><option value="">All outcomes</option>{REVIEW_OUTCOMES.map(outcome => <option key={outcome}>{outcome}</option>)}</select></label>
      <input type="hidden" name="pageSize" value={query.pageSize} />
      <button type="submit">Search</button>
      {(query.q || query.reviewState || query.outcome) && <Link href={`${BASE_PATH}?pageSize=${query.pageSize}`}>Clear search</Link>}
    </form>
    <DataPanel title="Loss review">
      <TableShell label="Loss review jobs"><table className={styles.table}>
        <thead><tr>{BOARD6_COLUMNS.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{filtered.slice((page - 1) * query.pageSize, page * query.pageSize).map(row => <tr key={row.jobUuid}>
          <td><strong>{row.jobNumber}</strong></td>
          <td>{(row.board6 ? row.board6.cells[1] : row.customer) || 'Not supplied'}</td>
          <td>{(row.board6 ? row.board6.cells[2] : row.site) || 'Not supplied'}</td>
          {[3, 4, 5, 6, 7].map(index => <td key={index}>{row.board6?.cells[index] || 'Not supplied'}</td>)}
          <td>
            <div className={styles.reasonBlock}><strong>Recorded on Board 6</strong><div>{row.board6?.cells[8] || 'Not supplied'}</div>{row.board6?.cells[8] && <div className={styles.secondary}>Source entry — verification pending</div>}</div>
            <div className={styles.reasonBlock}><strong>Suggested reason</strong>{row.suggestion ? <><div>{reason(row.suggestion)}</div><div className={styles.secondary}>Unreviewed suggestion</div><div className={styles.secondary}>{row.suggestion.sourceAndDate || 'No source/date supplied'}</div></> : <><div>Unknown</div><div className={styles.secondary}>No supported suggestion</div></>}</div>
            <div className={styles.reasonBlock}><strong>Confirmed reason</strong>{row.decision ? <><div>{reason(row.decision.values)}</div><div className={styles.secondary}>{row.decision.values.sourceAndDate}</div></> : <><div>No confirmed decision</div>{row.reviewState === 'Existing entry needs reconciliation' && <div className={styles.secondary}>Existing staff entry — verification pending</div>}</>}</div>
          </td>
          <td>
            {row.board6?.cells[9] && <div className={styles.reasonBlock}><strong>Board 6</strong><div>{row.board6.cells[9]}</div></div>}
            <div>{row.reviewState}</div><div className={styles.secondary}>Outcome: {savedOutcome(row)}</div>
            {row.inLatestPublication === false && <div className={styles.secondary}>Outside latest Kanban publication — history retained</div>}
            {row.needsRereview && <div className={styles.secondary}>New evidence needs review</div>}
            {row.decision && <div className={styles.secondary}>{row.decision.reviewerName} · {reviewedTime(row.decision.reviewedAt)} NZ time</div>}
            <Link href={`${BASE_PATH}/${row.jobUuid}?${lossReviewQueryString(current)}`}>Review {row.jobNumber}</Link>
          </td>
        </tr>)}</tbody>
      </table></TableShell>
      {!loadFailed && filtered.length === 0 && <FeedbackState tone="empty">{rows.length === 0 ? 'No loss-review cases have been received yet.' : 'No jobs match these filters.'}</FeedbackState>}
      <PaginationBar count={`${filtered.length} job${filtered.length === 1 ? '' : 's'}`} page={page} pageCount={pageCount} label="Loss review pages"
        previous={page > 1 ? <Link href={href({ page: String(page - 1) })}>Previous</Link> : <span aria-disabled="true">Previous</span>}
        next={page < pageCount ? <Link href={href({ page: String(page + 1) })}>Next</Link> : <span aria-disabled="true">Next</span>}
        pageSize={<form action={BASE_PATH}>{Object.entries(current).filter(([name]) => !['pageSize', 'page'].includes(name)).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}<label htmlFor="loss-review-page-size">Page size</label><select id="loss-review-page-size" name="pageSize" defaultValue={query.pageSize}>{PAGE_SIZES.map(size => <option key={size}>{size}</option>)}</select><button type="submit">Apply</button></form>} />
    </DataPanel>
  </div>
}
