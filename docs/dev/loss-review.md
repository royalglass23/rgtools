# Loss review implementation boundary

RG-410 adds `/dashboard/loss-review` and `/dashboard/loss-review/[jobUuid]`, with business
logic in `apps/web/modules/loss-review`. It uses the Work Orders PageHeader/DataPanel/
TableShell/PaginationBar components and theme tokens. Current stored admin role gates
pages and every save; stale JWT role claims and navigation visibility do not authorize
writes. Staff access is not enabled by this change.

RG-411 connects the existing authenticated `POST /api/kanban/publish` channel to a separate
`board:"loss-review"`, schema-version-1 contract. Work Orders v1 and its stored snapshot
remain separate. The receiver validates complete publications before an atomic snapshot,
observation, latest-version and audit write. Invalid, partial, stale, conflicting or
ambiguous deliveries retain the last accepted source. Immutable retries deduplicate by
publication ID and content hash, including IDs already used by another board.

The internal saved-file seam remains `parseSavedPacket(packetText, mappingText, metadata)`
followed by `importLossReviewPacket(normalized, actor, database?)`. It has no UI, HTTP
import endpoint or source collector. Real-data import/publication requires separate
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
readable as null. That display-only addition required no migration, and no metric, source reason or date
is inferred from staff decisions. The table uses Board 6's ten columns; source evidence,
suggestions and human-confirmed reasons remain separately labelled within evidence,
with status and the human Review link in Review step. The existing decision write path
and its concurrency/auth/audit rules are unchanged.

## Automatic Board 6 publication

The new contract requires `schemaVersion:1`, `board:"loss-review"`, UUID `publicationId`,
`complete:true`, `sourceAsOf` and `generatedAt` as valid UTC ISO timestamps with milliseconds,
explicit `boardDate` as YYYY-MM-DD, nonempty `coverage`, and `cases`. An optional UUID
`requestId` is retained. `boardDate` is the builder's explicit as-of date; it is never
inferred by slicing a UTC cutoff, which can differ from the New Zealand board date.
Unknown fields fail validation. The shared receiver retains its 4 MiB limit and existing
publisher authentication. No new secret or refresh webhook is introduced.

Each case requires stable `jobUuid`, `jobNumber`, nullable `customer` and `site`, `board6`
(exactly ten string cells, with matching job reference, or null for continuation cases),
and `evidence`. Each evidence entry requires a unique-per-case `sourceId`, nullable valid
`evidenceDate`, nonempty `basis`, nullable `text` and `sourceReference`, and explicit
boolean `synthetic`. Missing evidence is an empty array. No bot decision, legacy reason
or suggestion fields are accepted. Suggestions use the existing conservative evidence
matcher and remain unreviewed. Received source attribution is evidence to check, not a
human confirmation.

`kanban.loss-review.latest.v1` holds accepted source metadata; publication audit events
use `kanban.loss-review.publication`. Migration 0075 makes snapshot `importedBy` nullable
and adds checked `sourceKind` provenance: manual imports require a human importer;
Kanban publications require no human importer. Existing manual snapshots retain their
provenance. Apply this migration before deploying the receiver to a shared environment.
The earlier Board 6 display-only addition required no migration; this feed addition does.

Incoming publications preserve baseline staff values and all human revisions, attribution,
explanations and next-check dates. Changed evidence flags re-review; an unchanged publication
advances freshness without reopening a review. A complete empty publication is valid.
Jobs missing from the newest feed retain their decisions/history and are labelled outside
the latest publication. No source row can erase a staff decision.

The list/detail show source cutoff, generated/received times and coverage. While visible,
the screen checks its accepted RGTools publication version every 30 seconds. Detail drafts,
preview and pending actions defer refresh and show an update notice. A stale save still
fails against the captured revision/snapshot. There is no new manual bot trigger: the
existing Work Orders trigger is not proof of Board 6 production.

`scripts/kanban/board6_publisher.py` is a code-only adapter/sender for the completed in-memory
Board 6 rows and explicit source evidence. Its default preparation/validation does not
send; sending is an explicit CLI action using the existing connection environment names.
The installation packet under ignored `docs/codex/loss-review/` records saved producer
evidence and the unverified current routine binding. It must be reconciled with the actual
installed publisher before live activation. No installed bot source/routine was changed.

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
node apps/web/tests/fixtures/loss-review-database.mjs http-kanban
```

`test` applies migrations and runs the integration/action journey suite; `build` invokes
Next directly against the same isolated database, bypassing the package build's automatic
shared-config migration. Both stop the task PostgreSQL process and bridge afterward.
`prepare` leaves this owned fixture running for diagnosis; `stop` verifies identity before
stopping it. `http` requires that isolated build and checks actual credential sign-in,
authorized/denied pages and a built server-action POST against a temporary Next server on
127.0.0.1:3060; its accounts/data are fictional. No browser interaction is involved.
These local checks do not establish deployed behavior or native visual acceptance.
`http-kanban` exercises an actual authenticated fictional publisher POST, exact displayed
columns, human Confirm and a newer publication that preserves that decision, through the
built application. It also checks publisher and page/action authorization. The fixture
creates temporary random secrets; it does not read real connection credentials.

Deployment, application of migrations to shared/live databases, real-data import and staff
access enablement and producer/routine activation remain separate decisions. This
implementation creates no reminders, ServiceM8 write path or live collection path.
