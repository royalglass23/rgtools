# System Health

Open **Admin → System Health** in RGTools. It covers Kanban publication for Work Orders, Quote Tracker on the RGTools website and inside ServiceM8, Cost Calculator, and the first Cloudflare and Neon checks. Quote Tracker overview, list and detail each have independent status. The shared ServiceM8 add-on launch has its own row. Configuration problems can surface even before a signed launch arrives.

## Finding a failure

1. Start at **Needs attention**. Select a failure to open its system row. Expand any system to see its checks, timestamps and evidence. Quote Tracker lists ServiceM8 and RGTools separately within its row.
2. Read the stage. Work Orders distinguishes validation, storage and publication acceptance. The embedded Quote Tracker distinguishes access lookup, data loading and response rendering. The web path tracks its page data reads.
3. Open **Recently recovered** to see the latest recovery times. Open **Workflow timeline** to filter individual runs. A successful run on the same operation marks recovery.
4. Record a reported issue if staff experience a problem the timeline cannot explain. Use a short summary and optionally attach the run reference and Linear issue number. The issue stays open until an admin resolves it.

The timeline groups consecutive occurrences of the same failed stage within the displayed 100 events. Work Orders success and recovery come from the publication acceptance audit record. A replay of an already accepted Work Orders publication does not create a new success. Major changes show allowlisted configuration audit events and the serving Git commit when available.

## Cost Calculator and connected services

In production, an admin can select **Check dependencies**. The results record one run reference with separate status for the calculator page, published pricing, Cloudflare quote viewer and tracking preflight, R2 bucket metadata, and a Neon read-only query. The checks run on demand. Successful checks become stale after 24 hours. Cloudflare endpoint reachability leaves scheduled worker execution, Turnstile and actual tracking writes unverified. R2 uses the RGTools quote storage configuration. A metadata permission failure appears separately from a bucket read failure.

Actual calculator enquiries produce separate timeline evidence for lead save, ServiceM8 inbox handoff and the email provider accepting a message. Inbox processing, actual email receipt and in-browser calculation require separate evidence. The **Check dependencies** action does not submit enquiries or invoke delivery. For a test that exercises failure and retry, use fictional data and mocked ServiceM8 and email adapters.

The in-app dashboard needs its database to read and persist evidence. During a database outage, the existing readiness endpoint can report the failure to a configured external monitor. Production monitor setup is independent of this rollout.

## Independent monitoring

The dashboard combines workflow results with current checks and recent incidents from the independent Cloudflare Worker. The Worker keeps its own history and sends staff alerts even when RGTools or Neon is unavailable. Viewing the dashboard reads the Worker without starting any checks. When both an automatic and a manual check cover an operation, the latest evidence is shown with its source and the other result is available in the same row. A confirmed automatic incident stays visible until the monitor records recovery.

Configure `SYSTEM_HEALTH_MONITOR_URL` with the Worker origin and store `SYSTEM_HEALTH_MONITOR_TOKEN` as a server-only secret. The status panel flags results as stale after 45 minutes without a completed round. The Worker checks Neon and calculator pricing hourly and runs the other endpoint checks every 15 minutes.

## Quote Tracker inside ServiceM8

The automatic **Add-on launch preflight** runs every 15 minutes. It reads the published manifest, checks for the RGTools menu entry, and sends OPTIONS to confirm the launch callback advertises POST. The dashboard identifies the failed step and records when the preflight recovers. Deploy the dashboard support before enabling the new Worker check so the dashboard can recognise its check ID. After enabling the Worker, retain that dashboard support during rollbacks because the Worker persists its results.

The **Shared add-on launch** and embedded views use genuine signed ServiceM8 requests. A successful shared launch provides Quote Tracker evidence when the staff member has access to Quote Tracker. Launch-session errors, rendering errors, and embedded overview errors have their own stages. Preflight recovery only closes the preflight incident. Verifying a native launch and the embedded overview requires an eligible ServiceM8 staff session.

## Monitoring settings

- Set `SYSTEM_HEALTH_WORK_ORDERS_MAX_AGE_MINUTES` to the agreed maximum age of a successful publication. Without a configured threshold, Work Orders is treated as on demand. Set `SYSTEM_HEALTH_WORK_ORDERS_PAUSED=true` for an intentional pause.
- To monitor RGTools availability independently of the app, supply `SYSTEM_HEALTH_PROBE_SECRET` through the approved environment secret store. Configure the external checker to send its bearer token to `GET /api/system-health/ready`. Expect an empty 200 on a successful database check and 503 on database failure or timeout. A connection failure covers the portal being unreachable. The endpoint requires its own token and responses are uncached.
- A successful embedded response is server-side evidence. A failure before RGTools receives a trusted ServiceM8 request, or a failure in the ServiceM8 browser after receipt, still needs end-to-end evidence. The independent monitor checks the RGTools website and dependencies. The ServiceM8 launch uses its own System Health evidence.

Structured workflow records use the existing `error_log` and manual issues use the existing `audit_log`. Event writes allow fixed stages and opaque run references. Request bodies, staff and customer IDs, session data, raw errors and stack traces are excluded from the new automatic records. Keep sensitive data out of manual issue summaries.
