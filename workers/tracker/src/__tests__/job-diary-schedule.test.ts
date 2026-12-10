import { afterEach, expect, it, vi } from 'vitest'
import worker from '../index'

const controller = {} as ScheduledController
afterEach(() => {
  vi.unstubAllGlobals()
})

it('calls only the authenticated production diary endpoint and reports failures', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 200 }))
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://elsewhere.example' } }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
  vi.stubGlobal('fetch', fetch)
  await worker.scheduled(controller, { DATABASE_URL: 'unused' })
  expect(fetch).not.toHaveBeenCalled()
  const env = { DATABASE_URL: 'unused', QUOTE_JOB_DIARY_CRON_SECRET: 'fixture-only' }
  await worker.scheduled(controller, env)
  expect(fetch).toHaveBeenCalledWith('https://www.rgtools.co.nz/api/cron/quote-job-diary', expect.objectContaining({
    headers: { authorization: 'Bearer fixture-only' }, redirect: 'manual',
  }))
  await expect(worker.scheduled(controller, env)).rejects.toThrow('HTTP 302')
  expect(fetch).toHaveBeenCalledTimes(2)
  await expect(worker.scheduled(controller, env)).rejects.toThrow('HTTP 502')
})
