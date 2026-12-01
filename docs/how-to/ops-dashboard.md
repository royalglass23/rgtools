# Ops Dashboard

After activation, open **ServiceM8 → Add-ons → Ops Dashboard**. The shared home lists:

- **Work Orders** — current Kanban work orders and installation-readiness tables.
- **Loss Review** — source evidence, suggestions and human-reviewed loss reasons.

This add-on is prepared locally; it is not yet activated. Initial access is limited
to existing authorised administrators linked to their ServiceM8 staff identity.

Choose a dashboard, search and use its page controls. **Home — Ops Dashboard** returns
to the dashboard list. More dashboards can be added there as Roxy needs them.
The source dates show which accepted data you are viewing. An empty Loss Review queue
means no review cases have reached that data store, not that no losses exist.

In Loss Review, open **Review loss**, compare the confirmed staff decision with the
unreviewed suggestion, and inspect evidence/source/date. Choose **Confirm**, **Correct**
or **Keep Unknown**, then preview before **Save decision**. Edits and previews do not
save automatically. Existing decisions remain in history. A changed source or competing
review can reject a stale save while retaining the draft for comparison.

The ServiceM8 Job action **Review loss** opens that job's saved review directly.
A job without a saved review shows that it is unavailable; opening the action does
not import the job or infer a loss reason. Reopen the add-on when its ten-minute
session expires.

Saving a review updates the review record only. It does not change the ServiceM8 job,
send messages or release held reminders. See the [review rules](loss-review.md).
