# RGTools ServiceM8 add-on

RG-413 extends RG-412 with one **RGTools** menu containing **Work Orders** and **Loss Review**.
RG-414 adds **Quote Tracker**, removes the per-job **Review loss**
registration and the two repeated RGTools labels inside the home. ServiceM8 keeps its
own title; dashboard pages retain their Home navigation. Old signed job callbacks retain
their existing bounded admin checks for compatibility. This is a dedicated
ServiceM8 presentation layer over existing RGTools data and domain services. It is a
web-service-hosted add-on: the UI opens inside ServiceM8, while code and records stay
in the existing RGTools backend. It does not embed the normal dashboard/login page.
The existing Office Agent/Draft reply add-on is separate and unchanged.

RG-415 is a local presentation repair against the existing RGTools visual system:
table cells retain native table layout, material previews support hover/focus/tap,
and quote metrics and activity use compact dashboard layouts. Source provenance
remains available in a disclosure. Transport, permissions and domain readers stay
unchanged. Release and native visual acceptance are separate pending gates.

Production code, private add-on registration and vendor-only OAuth are connected.
Native administrator launch, Work Orders search/paging/history, Loss Review filters
and return navigation were verified on 3 December 2026 without a second sign-in.
Quote Tracker period/list/detail/back/paging and the registered job-menu removal
were also verified in the native administrator session on that date. Configuration
remains default-off in environments without explicit setup.
Source imports and live Board 6 publication are separate; an available screen does
not establish an active feed or a populated Loss Review queue.

## Access and setup

Configuration uses `OPS_DASHBOARD_ENABLED` (default off), `OPS_DASHBOARD_APP_SECRET`,
`OPS_DASHBOARD_ACCOUNT_UUID`, `OPS_DASHBOARD_BASE_URL`, and `OPS_DASHBOARD_APP_ID`.
Use the new add-on's own App ID/secret, never the Kanban publisher credential or the
Office Agent secret. Approved origins are the stable dev Preview and
`https://www.rgtools.co.nz`. No real configuration is supplied by these source files.

After separately approved registration, use:

- Manifest: `/api/ops-dashboard/manifest`.
- Event callback: `/api/ops-dashboard/events`.
- Activation: `/api/ops-dashboard/oauth/start`.
- OAuth return: `/api/ops-dashboard/oauth/callback`.

One-time OAuth setup requires an existing RGTools administrator. It requests only
`vendor`, binds state to an HttpOnly browser nonce, rechecks the administrator and
verifies the configured ServiceM8 account. The token is transient and not stored:
operational reads use existing RGTools publications, not a new ServiceM8 collector.
Native launches subsequently identify staff without a second RGTools credentials form.

Launches require valid HS256 ServiceM8 signatures, the configured account, bounded
issued time and a launch ID. A namespaced audit ID consumes each launch atomically.
The callback permits ServiceM8's observed `application/x-www-form-urlencoded` label;
its entire bounded body must still be the original compact JWT. Do not parse form
fields or URL-decode the body before signature verification.
The signed staff UUID must match an existing `users.servicem8StaffUuid`. Existing
mapped staff/admin users may open home and Work Orders. Loss Review list/detail,
Job actions, versions, previews and saves require the current stored admin role,
including Roxy's explicitly linked authorised user. Check each view/command before
reading private data; hiding a destination is supplementary. There is no automatic
user creation, name matching, role promotion or grant. Follow-up requests recheck
that mapping and role; sessions expire after ten minutes. Internal session, preview
and setup tokens use separate signing purposes. Sessions/previews travel in POST
forms, never URL parameters or browser storage. The OAuth state is a separate,
browser-bound setup token, not an operational dashboard session.

Quote Tracker must pass the existing `userCanAccessSlug(actor.id, 'quote-tracker')`
check before every quote read, including current module and role-menu availability.
Its home visibility uses that same current access result. Mapping a ServiceM8 user or
being an administrator alone does not replace the owning access rules.

Keep the internal `ops-dashboard` paths, event names and `OPS_DASHBOARD_*` configuration
stable; RGTools is the public name. Preserve the single-account restriction because
existing records are not partitioned into a general multi-tenant model. Internal
`users.id` remains the review/audit actor identity; no schema migration is added.

The genuine native administrator launch passed the current bounded `iat`/`jti`,
strict auth shape and signature checks. This is not a native staff/Roxy session test.
Do not relax replay/freshness checks during later activation or troubleshooting.

## Data and review boundaries

Work Orders retains accepted Kanban publications, all five/eleven source columns,
current material grouping/descriptions, search and pagination. It does not reactivate
the retired local ProductEditor or recalculate staff planning values from raw jobs.
Independent Table A/B page sizes use 5/10/20/50. Publication history/change detail
reuse the same readers. A version POST reads only the current accepted publication;
visible pages check about every 30 seconds. The explicit Request update command uses
the existing Work Orders dispatch transport through a separately authorised adapter.
The standalone NextAuth action uses that same transport with its existing guard.
Acknowledgement is not completion and uncertain acceptance is not retried. No new
collector, credential, schedule or Board 6 refresh trigger is added.

Loss Review reads the same cases, observations, suggestions and human history. Source
cells remain separate from suggestions and saved staff decisions. Confirm, Correct and
Keep Unknown use existing domain validation. Preview signs the exact proposed input
and reviewer/session identity; Save rechecks role and delegates to the existing locked,
idempotent decision transaction. Changed revisions/snapshots reject stale forms and
retain the draft. Unknown cannot silently clear an established staff reason.

Loss Review filters retain review state, outcome, search, page and page size through
detail/preview/save/cancel. Bounded return navigation is separate from the signed
decision input. Source-version checks retain an open review/preview and show a notice
instead of replacing edits. Expiry disables requests while retaining the current DOM;
users reopen RGTools through ServiceM8 and can copy their visible draft for comparison.

Operational responses allow only the nonce-bound client script needed for version,
refresh and expiry handling. No session/preview token is placed in a URL, browser
storage or cookie. Initial native output can canonicalise its frame via a signed-session
POST to the existing view endpoint before same-origin background requests; no broader
CORS policy or public script route is required. Native launch and subsequent dashboard
navigation passed this transport in the authorised administrator session.

Review saves change RGTools-owned decisions only. There is no ServiceM8 job/note/status
write, message, reminder or queue/watermark operation. Existing staff values and all
history remain in their current tables. No database schema migration was added.

Quote Tracker reuses the existing overview, list and detail query owners and period,
filter and pagination rules. Its native adapter only reads saved quotes and engagement;
it does not create links, expire/delete quotes, edit tags/email gates, generate AI
guidance, collect conversations or open customer tracking URLs. No new credentials,
collector, schema or operational write is introduced.

Extend `OPS_DASHBOARDS` and its bounded view/controller/rendering contracts for future
dashboards. Keep one shared menu and native navigation; do not create another add-on
for each dashboard.

## Verification

`vitest.ops-dashboard.config.ts` disables environment-file/global-setup loading and
uses fictional adapters. Run from `apps/web`:

```powershell
node ../../node_modules/vitest/vitest.mjs run --config vitest.ops-dashboard.config.ts --pool threads --maxWorkers=1 --no-file-parallelism
```

The existing sentinel-verified disposable PostgreSQL fixture covers real storage and
HTTP without reading application credentials. From the repository root:

```powershell
node apps/web/tests/fixtures/loss-review-database.mjs test
node apps/web/tests/fixtures/loss-review-database.mjs build
node apps/web/tests/fixtures/loss-review-database.mjs http-ops
```

`http-ops` uses a built loopback Next server, fictional signed ServiceM8 events and
fictional data. It checks both dashboards, exact source cells, preview/Confirm,
idempotent retry, source refresh preserving the decision and current-role denial.
It does not contact ServiceM8, automate a browser or prove native launch acceptance.

The PR190 migration-fixture repair is checked by the existing CI command:

```powershell
node --test apps/web/tests/fixtures/kanban-security-evidence.checks.mjs
```

Its migration guard explicitly pins 76 contiguous reviewed entries with the exact
0074/0075 Loss Review tail and safe index-matching tags. Stale/future/corrupt journals
fail closed; loopback ownership/sentinel checks remain unchanged. A local check does
not rerun remote PR190 CI or certify the browser security lane.

Owning platform references: [manifest](https://developer.servicem8.com/docs/manifest-reference),
[web-service add-ons](https://developer.servicem8.com/docs/web-service-hosted-add-ons),
[authentication](https://developer.servicem8.com/docs/authentication), and
[SDK styling](https://developer.servicem8.com/docs/add-on-style).
