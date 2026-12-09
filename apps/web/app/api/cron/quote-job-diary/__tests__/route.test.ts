// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'
import { syncQuoteJobDiary } from '@/modules/quote-tracker/job-diary-sync'
import { GET } from '../route'

vi.mock('@/modules/quote-tracker/job-diary-sync', () => ({ syncQuoteJobDiary: vi.fn() }))

const request = (authorization?: string) => new Request('https://rgtools.example/api/cron/quote-job-diary', {
  headers: authorization ? { authorization } : {},
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('quote Job Diary cron', () => {
  it('requires the cron credential even while disabled', async () => {
    vi.stubEnv('QUOTE_JOB_DIARY_CRON_SECRET', undefined)
    expect((await GET(request('Bearer test'))).status).toBe(401)
    vi.stubEnv('QUOTE_JOB_DIARY_CRON_SECRET', 'expected')
    expect((await GET(request('Bearer test'))).status).toBe(401)
    expect(syncQuoteJobDiary).not.toHaveBeenCalled()
  })

  it('runs only after explicit enablement', async () => {
    vi.stubEnv('QUOTE_JOB_DIARY_CRON_SECRET', 'test')
    vi.stubEnv('QUOTE_JOB_DIARY_ENABLED_AT', undefined)
    expect(await (await GET(request('Bearer test'))).json()).toEqual({ ok: true, enabled: false })
    vi.stubEnv('QUOTE_JOB_DIARY_ENABLED_AT', 'yesterday')
    expect((await GET(request('Bearer test'))).status).toBe(503)
    expect(syncQuoteJobDiary).not.toHaveBeenCalled()

    vi.stubEnv('QUOTE_JOB_DIARY_ENABLED_AT', '2026-01-01T00:00:00Z')
    vi.stubEnv('QUOTE_JOB_DIARY_PILOT_JOB_UUID', undefined)
    vi.stubEnv('QUOTE_JOB_DIARY_ALL_JOBS_ENABLED', undefined)
    expect(await (await GET(request('Bearer test'))).json()).toEqual({ ok: true, enabled: false })
    vi.stubEnv('QUOTE_JOB_DIARY_PILOT_JOB_UUID', 'invalid')
    expect((await GET(request('Bearer test'))).status).toBe(503)
    const jobUuid = '00000000-0000-4000-8000-000000000001'
    vi.stubEnv('QUOTE_JOB_DIARY_PILOT_JOB_UUID', jobUuid)
    vi.stubEnv('QUOTE_JOB_DIARY_ALL_JOBS_ENABLED', 'true')
    expect((await GET(request('Bearer test'))).status).toBe(503)
    expect(syncQuoteJobDiary).not.toHaveBeenCalled()
    vi.stubEnv('QUOTE_JOB_DIARY_ALL_JOBS_ENABLED', undefined)
    vi.mocked(syncQuoteJobDiary).mockResolvedValue({ queued: 2, delivered: 1, failed: 1 })
    expect((await GET(request('Bearer test'))).status).toBe(502)
    expect(syncQuoteJobDiary).toHaveBeenCalledWith(new Date('2026-01-01T00:00:00Z'), { jobUuid })
  })
})
