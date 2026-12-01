# Ops Dashboard ServiceM8 add-on

RG-412 provides one **Ops Dashboard** menu with **Work Orders** and **Loss Review**,
plus a **Review loss** Job action opening the same review detail. This is a dedicated
ServiceM8 presentation layer over existing RGTools data and domain services. It is a
web-service-hosted add-on: the UI opens inside ServiceM8, while code and records stay
in the existing RGTools backend. It does not embed the normal dashboard/login page.
The existing Office Agent/Draft reply add-on is separate and unchanged.

The implementation is local, default-off and not registered or deployed to ServiceM8.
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
The signed staff UUID must match an existing `users.servicem8StaffUuid` whose current
role is admin. There is no automatic user creation or grant. Follow-up requests recheck
that mapping and role; sessions expire after ten minutes. Internal session, preview
and setup tokens use separate signing purposes. Sessions/previews travel in POST
forms, never URL parameters or browser storage. The OAuth state is a separate,
browser-bound setup token, not an operational dashboard session.

## Data and review boundaries

Work Orders retains accepted Kanban publications, all five/eleven source columns,
current material grouping/descriptions, search and pagination. It does not reactivate
the retired local ProductEditor or recalculate staff planning values from raw jobs.
Home/Apply reload accepted data; no new bot refresh, collection or schedule is added.

Loss Review reads the same cases, observations, suggestions and human history. Source
cells remain separate from suggestions and saved staff decisions. Confirm, Correct and
Keep Unknown use existing domain validation. Preview signs the exact proposed input
and reviewer/session identity; Save rechecks role and delegates to the existing locked,
idempotent decision transaction. Changed revisions/snapshots reject stale forms and
retain the draft. Unknown cannot silently clear an established staff reason.

Review saves change RGTools-owned decisions only. There is no ServiceM8 job/note/status
write, message, reminder or queue/watermark operation. Existing staff values and all
history remain in their current tables. No database schema migration was added.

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

Owning platform references: [manifest](https://developer.servicem8.com/docs/manifest-reference),
[web-service add-ons](https://developer.servicem8.com/docs/web-service-hosted-add-ons),
[authentication](https://developer.servicem8.com/docs/authentication), and
[SDK styling](https://developer.servicem8.com/docs/add-on-style).
