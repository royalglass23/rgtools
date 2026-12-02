import { describe, expect, it, vi } from 'vitest'
import { dispatchWorkOrdersRefresh } from '@/modules/kanban/bot-refresh-service'

const env = { KANBAN_BOT_WEBHOOK_URL: 'https://fictional.example.test/refresh', KANBAN_BOT_WEBHOOK_SECRET: 'fictional-trigger', KANBAN_PUBLISH_SECRET: 'fictional-publisher' }

describe('shared Work Orders dispatch transport', () => {
  it('keeps the existing routine command, acknowledgement and redirect protections', async () => {
    const fetcher = vi.fn(async () => new Response('', { status: 200 }))
    const result = await dispatchWorkOrdersRefresh(env, fetcher)
    expect(result).toEqual({ ok: true, requestId: expect.any(String) })
    expect(fetcher).toHaveBeenCalledWith(env.KANBAN_BOT_WEBHOOK_URL, expect.objectContaining({
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { Authorization: 'Bearer fictional-trigger', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'refresh_work_orders', requestId: result.ok ? result.requestId : '' }),
    }))
  })
  it('does not retry uncertain acceptance or claim that collection completed', async () => {
    const fetcher = vi.fn(async () => { throw new Error('private transport detail') })
    expect(await dispatchWorkOrdersRefresh(env, fetcher)).toEqual({ ok: false, error: 'Update request acceptance could not be confirmed. Existing rows remain available; check the bot before retrying.' })
    expect(fetcher).toHaveBeenCalledOnce()
  })
  it('rejects unsafe configuration and sharing the publisher secret before dispatch', async () => {
    const fetcher = vi.fn()
    for (const values of [{ ...env, KANBAN_BOT_WEBHOOK_URL: 'http://fictional.example.test' }, { ...env, KANBAN_BOT_WEBHOOK_SECRET: env.KANBAN_PUBLISH_SECRET }]) {
      expect(await dispatchWorkOrdersRefresh(values, fetcher)).toMatchObject({ ok: false })
    }
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('does not treat HTTP202 as the existing routine acknowledgement', async () => {
    const fetcher = vi.fn(async () => new Response('', { status: 202 }))
    expect(await dispatchWorkOrdersRefresh(env, fetcher)).toMatchObject({ ok: false })
    expect(fetcher).toHaveBeenCalledOnce()
  })
})
