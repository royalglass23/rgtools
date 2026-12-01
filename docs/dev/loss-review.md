# Loss review implementation boundary

RG-410 adds `/dashboard/loss-review` and `/dashboard/loss-review/[jobUuid]`, with business
logic in `apps/web/modules/loss-review`. It uses the Work Orders PageHeader/DataPanel/
TableShell/PaginationBar components and theme tokens. Current stored admin role gates
pages and every save; stale JWT role claims and navigation visibility do not authorize
writes. Staff access is not enabled by this change.

The internal saved-file seam is `parseSavedPacket(packetText, mappingText, metadata)`
followed by `importLossReviewPacket(normalized, actor, database?)`. It has no UI, HTTP
import endpoint, source collector, bot or routine. Real-data import requires separate
authorization. Never pass an application's normal database to a test/import as a shortcut.

Packets must retain `send_enabled:false`, `live_changes_enabled:false`,
`reminders:"On hold"` and an empty queued-message array. Pair the prototype's jobNumber-only
packet with its exact saved `{cases:[{uuid,job_number}]}` mapping. Missing/duplicate/
conflicting identities fail instead of joining by resemblance. Preserve exact packet and
mapping JSON text for provenance; raw bodies belong in protected snapshot storage, not
source-control fixtures, generic logs or analytics.

The mapping can optionally include `board6: {sourceAsOf, tables}` from the saved Board 6
model. Set its explicit ISO date from the accompanying saved-build acceptance record;
do not infer it from Lost on or import time. Its first table must retain the exact ten
Board 6 headings, string cells, and `ids: [[jobNumber], ...]`. Every displayed identity
must exist uniquely in the explicit UUID mapping. A subset is valid: continuation cases
outside the Board 6 display remain available with absent Board 6 context. The original
`company_name`/`job_address` saved-review keys are also accepted for customer/address.

The adapter retains source cells verbatim inside existing observation JSONB, with the
Board 6 date distinct from the review-packet date. Mapping bytes and Board 6 cells are
covered by the existing mapping/import hashes. Old observations lacking `board6` remain
readable as null. No schema migration is required, and no metric, source reason or date
is inferred from staff decisions. The table uses Board 6's ten columns; source evidence,
suggestions and human-confirmed reasons remain separately labelled within evidence,
with status and the human Review link in Review step. The existing decision write path
and its concurrency/auth/audit rules are unchanged.

Dedicated snapshots, cases, observations and decision-revision tables preserve input
bytes/hashes, baseline legacy fields, incoming observations and every human review.
Imports never replace a decision or baseline staff value. Divergent legacy values require
explicit reconciliation. New evidence flags a review without erasing it. The conservative
saved suggestion vocabulary follows the reviewed offline prototype; unsupported or
conflicting bodies abstain. This does not authenticate source attribution or measure
real-world classifier accuracy.

`saveLossReviewDecision` locks the case, checks the expected revision/snapshot, validates
action/evidence/outcome prerequisites and writes the decision, revision and safe audit
metadata in one transaction. An identical request ID/payload/actor returns its original
decision; a changed retry fails. The server derives new reviewer/time metadata. Existing
imported attribution is retained separately. No source job, reminder watermark, notice
flag, Workbook or Kanban publication path is written.

## Isolated verification

If pnpm's configured runtime launcher is unavailable, the focused installed-binary
invocation runs from `apps/web`:

```powershell
node ../../node_modules/vitest/vitest.mjs run modules/loss-review/__tests__ --maxWorkers=1
```

The owned fixture requires local PostgreSQL 18 binaries. On Windows it uses
`C:/Program Files/PostgreSQL/18/bin`. It creates only the task cluster under ignored
`tmp/rg410/database` and database `rg410_loss_review`, role `rg410`, PostgreSQL port 55450,
and a temporary Neon protocol bridge on port 55451, all bound to `127.0.0.1`. It checks
database/role/address/port plus an owner sentinel before migrations, resets and writes.
It never reads application .env files. Existing unmarked clusters/databases are rejected.

```powershell
node apps/web/tests/fixtures/loss-review-database.mjs test
node apps/web/tests/fixtures/loss-review-database.mjs build
node apps/web/tests/fixtures/loss-review-database.mjs http
```

`test` applies migrations and runs the integration/action journey suite; `build` invokes
Next directly against the same isolated database, bypassing the package build's automatic
shared-config migration. Both stop the task PostgreSQL process and bridge afterward.
`prepare` leaves this owned fixture running for diagnosis; `stop` verifies identity before
stopping it. `http` requires that isolated build and checks actual credential sign-in,
authorized/denied pages and a built server-action POST against a temporary Next server on
127.0.0.1:3060; its accounts/data are fictional. No browser interaction is involved.
These local checks do not establish deployed behavior or native visual acceptance.

Deployment, application of migrations to shared/live databases, real-data import and staff
access enablement remain separate decisions. This implementation creates no reminders,
ServiceM8 write path or live collection path.
