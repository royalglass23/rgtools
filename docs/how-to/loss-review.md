# Loss review

Loss review follows the Work Orders table layout and is initially restricted to current
administrators. Open **Dashboard → Loss review**. This implementation is local and pending
activation of the automatic Kanban feed; deployment, real-data publication/import,
reminders and ServiceM8 changes remain held.

The queue reads accepted Kanban Board 6 publications. Existing saved review cases remain
available, including jobs outside the newest feed. Source cutoff, received time and
coverage show which publication you are reviewing. Search a job/customer/site, filter review state or
outcome, and use the familiar page-size/Previous/Next controls. Opening Review and returning
retains the list filters. An empty queue means no cases have reached this screen; it does
not mean Royal Glass has no losses.

The table follows Kanban Board 6 in this order: **Job#, Customer, Address, Value, Lost on,
Admin effort, Customer contacts, Our contacts, Recorded reason / evidence, Review step**.
Value, dates, effort and contact counts are copied from the saved Board 6 output without
recalculation. Missing source cells say Not supplied; missing contacts are not counted as
zero. Lost on is the saved source date, separate from the human-reviewed outcome.
Recorded Board 6 evidence, unreviewed suggestions and confirmed reasons have separate
labels within the evidence column. Review step contains the saved step, review status
and the link to the human actions. Wider review cases remain visible even when no saved
Board 6 display row is available.

Each job separates **Saved staff decision** from **Unreviewed suggestion**. Check the
evidence text, source reference, evidence date, coverage and uncertainty. Evidence dates,
snapshot/import dates and human review dates have different meanings. Missing evidence
remains unavailable. Legacy copied entries are shown as verification pending, not newly
human-confirmed by their import.

- **Confirm** reviews a supported suggestion. Check attribution/context, complete the
  required fields, preview the result and Save. A differing saved staff decision requires
  Correct instead.
- **Correct** starts from the existing staff values when present. Review the evidence,
  explain a change to an existing entry, preview before/after and Save. Earlier decisions
  remain in history.
- **Keep Unknown** records that the evidence does not establish a reason. Explain why it
  remains uncertain. This cannot clear a known staff reason or internal decline decision;
  use an explicit correction if a previous interpretation must be withdrawn.

Cancel makes no change. The system records the actual signed-in reviewer and save time.
If another reviewer or imported snapshot changes the case, a stale save is rejected and
your draft stays visible. The screen checks for newer accepted publications while visible;
an open edit/preview is retained and shows an update notice instead of refreshing your draft.
Compare the current case before opening a fresh review. Retrying
an unchanged save does not add another decision.

Choose one client reason: Price / budget; Chose another supplier; Lead time / availability;
Project cancelled; Main contractor lost tender; Requirements changed / DIY; Other. A known
Other reason needs an explanation. If price explicitly caused selection of another supplier,
use Price / budget as the primary reason.

**No response** keeps the client reason Unknown and requires follow-up-log evidence and a
next-check date. **On hold** is a delay, keeps the client reason Unknown and needs client or
explicitly relayed evidence plus a next-check date. **RG declined / no quote** uses Not
applicable for the client reason and a separate internal reason with internal-decision
evidence. A next-check date is recorded information; it does not schedule a reminder.

Silence, keywords, job status and a missing `Lost reason:` prefix do not establish a cause.
All review saves affect RGTools-owned decisions only. They do not change ServiceM8, send
messages, release held reminders or alter the source workbook/notice ledger.
