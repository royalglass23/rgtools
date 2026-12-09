import { syncQuoteJobDiary } from '@/modules/quote-tracker/job-diary-sync'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(request: Request) {
  const cronSecret = process.env.QUOTE_JOB_DIARY_CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  const configuredStart = process.env.QUOTE_JOB_DIARY_ENABLED_AT?.trim()
  if (!configuredStart) return Response.json({ ok: true, enabled: false })
  const enabledAt = new Date(configuredStart)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(configuredStart) || !Number.isFinite(enabledAt.getTime())) {
    return Response.json({ ok: false, error: 'Invalid quote diary enablement timestamp.' }, { status: 503 })
  }
  if (enabledAt > new Date()) return Response.json({ ok: true, enabled: false })

  const jobUuid = process.env.QUOTE_JOB_DIARY_PILOT_JOB_UUID?.trim()
  const allJobs = process.env.QUOTE_JOB_DIARY_ALL_JOBS_ENABLED === 'true'
  if (!jobUuid && !allJobs) return Response.json({ ok: true, enabled: false })
  if (jobUuid && (allJobs || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(jobUuid))) {
    return Response.json({ ok: false, error: 'Invalid quote diary posting scope.' }, { status: 503 })
  }

  try {
    const result = await syncQuoteJobDiary(enabledAt, jobUuid ? { jobUuid } : { allJobs: true })
    return Response.json({ ok: result.failed === 0, ...result }, { status: result.failed ? 502 : 200 })
  } catch {
    console.error('RGTools quote job diary sync failed.')
    return Response.json({ ok: false, error: 'Quote Job Diary sync failed.' }, { status: 500 })
  }
}
