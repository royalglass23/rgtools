# System Health

Open **Admin → System Health** in RGTools. The first rollout covers Kanban publication for Work Orders and Quote Tracker on the RGTools website and inside ServiceM8. Overview, list and detail each have independent status. The shared ServiceM8 add-on launch has its own row. Configuration problems can surface even before a signed launch arrives.

## Finding a failure

1. Find the failing operation. Select its latest evidence to filter the timeline by run reference.
2. Read the stage. Work Orders distinguishes validation, storage and publication acceptance. The embedded Quote Tracker distinguishes access lookup, data loading and response rendering. The web path tracks its page data reads.
3. Clear the run filter to see related failures and recovery on later attempts. A successful run on the same operation marks recovery. Healthy RGTools web activity does not clear an embedded failure.
4. Record a reported issue if staff experience a problem the timeline cannot explain. Use a short summary and optionally attach the run reference and Linear issue number. The issue stays open until an admin resolves it.

The timeline groups consecutive occurrences of the same failed stage within the displayed 100 events. Work Orders success and recovery come from the publication acceptance audit record. A replay of an already accepted Work Orders publication does not create a new success. Major changes show allowlisted configuration audit events and the serving Git commit when available.

## Monitoring settings

- Set `SYSTEM_HEALTH_WORK_ORDERS_MAX_AGE_MINUTES` to the agreed maximum age of a successful publication. Without a configured threshold, Work Orders is treated as on demand. Set `SYSTEM_HEALTH_WORK_ORDERS_PAUSED=true` for an intentional pause.
- To monitor RGTools availability independently of the app, supply `SYSTEM_HEALTH_PROBE_SECRET` through the approved environment secret store. Configure the external checker to send its bearer token to `GET /api/system-health/ready`. Expect an empty 200 on a successful database check and 503 on database failure or timeout. A connection failure covers the portal being unreachable. The endpoint requires its own token and responses are uncached.
- A successful embedded response is server-side evidence. A failure before RGTools receives a trusted ServiceM8 request, or a failure in the ServiceM8 browser after receipt, still needs end-to-end evidence. No external checker is provisioned by this change.

Structured workflow records use the existing `error_log` and manual issues use the existing `audit_log`. Event writes allow fixed stages and opaque run references. Request bodies, staff and customer IDs, session data, raw errors and stack traces are excluded from the new automatic records. Keep sensitive data out of manual issue summaries.
