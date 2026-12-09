// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPS_CLIENT_SCRIPT } from '../client'

function page(view = 'work-orders', draft = false) {
  document.body.replaceWith(document.createElement('body'))
  document.body.innerHTML = `<p data-ops-status role="status"></p><form method="post" data-ops-version action="http://localhost:3000/api/ops-dashboard/view"><input name="session" value="signed-session"><input name="command" value="version"><input name="view" value="${view === 'loss-detail' ? 'loss-review' : view}"></form><form method="post" data-ops-reload action="http://localhost:3000/api/ops-dashboard/view"><input name="session" value="signed-session"><input name="command" value="navigate"></form><form method="post" data-ops-refresh action="http://localhost:3000/api/ops-dashboard/view"><input name="session" value="signed-session"><input name="command" value="refresh-work-orders"><button>Request update</button></form>${draft ? '<form method="post" class="review-form" action="http://localhost:3000/api/ops-dashboard/view"><input name="session" value="signed-session"><input name="command" value="preview"><textarea name="explanation">My unsaved evidence notes</textarea><button>Correct</button></form>' : ''}`
  document.body.dataset.opsView = view
  document.body.dataset.sourceVersion = 'publication-one'
  document.body.dataset.sessionExpiresAt = String(Math.floor(Date.now() / 1000) + 600)
}
const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

describe('RGTools embedded client behaviour', () => {
  let fetchMock: ReturnType<typeof vi.fn>
  let submit: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-02T00:00:00Z'))
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    fetchMock = vi.fn(async () => ({ status: 200, ok: true, json: async () => ({ version: 'publication-one' }) }))
    vi.stubGlobal('fetch', fetchMock)
    submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined)
    page()
  })
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it.each([true, false])('supports copying a tracked link with clipboard availability %s', async available => {
    page('get-quote-link')
    document.body.insertAdjacentHTML('beforeend', '<input id="tracked-link" readonly value="https://quotes.royalglass.co.nz/q/fictional"><button type="button" data-copy-quote-link>Copy link</button>')
    const writeText = vi.fn()
    if (available) writeText.mockResolvedValue(undefined)
    else writeText.mockRejectedValue(new Error('Clipboard unavailable'))
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    window.eval(OPS_CLIENT_SCRIPT)
    document.querySelector<HTMLButtonElement>('[data-copy-quote-link]')!.click()
    await settle()
    expect(writeText).toHaveBeenCalledExactlyOnceWith('https://quotes.royalglass.co.nz/q/fictional')
    expect(document.querySelector('[data-ops-status]')?.textContent).toContain(available ? 'Quote link copied' : 'Ctrl+C')
    if (!available) expect(document.activeElement?.id).toBe('tracked-link')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('posts the direct save to the form URL even when the action field shadows the DOM property', async () => {
    document.body.insertAdjacentHTML('beforeend', '<form action="http://localhost:3000/api/ops-dashboard/view" data-test-review><input type="hidden" name="session" value="signed-session"><input type="hidden" name="command" value="save-review"><input type="hidden" name="action" value="correct"><button>Save decision</button></form>')
    const form = document.querySelector<HTMLFormElement>('[data-test-review]')!
    Object.defineProperty(form, 'action', { value: form.elements.namedItem('action') })
    fetchMock.mockResolvedValueOnce({ status: 200, ok: true, headers: new Headers({ 'content-type': 'text/html' }), text: async () => `<body data-ops-view="home" data-session-expires-at="${Math.floor(Date.now() / 1000) + 600}"><p>Decision saved.</p></body>` })
    window.eval(OPS_CLIENT_SCRIPT)
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await settle()
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:3000/api/ops-dashboard/view', expect.objectContaining({ method: 'POST' }))
    const request = fetchMock.mock.calls[0]?.[1] as { body: URLSearchParams }
    expect(request.body.get('command')).toBe('save-review')
    expect(request.body.get('action')).toBe('correct')
    expect(document.body.textContent).toContain('Decision saved.')
  })

  it('focuses the decision history when opened from a Loss Review row', async () => {
    document.body.insertAdjacentHTML('beforeend', '<form action="http://localhost:3000/api/ops-dashboard/view" data-open-loss-history><input name="command" value="navigate"><button>View history (2)</button></form>')
    fetchMock.mockResolvedValueOnce({
      status: 200, ok: true, headers: new Headers({ 'content-type': 'text/html' }),
      text: async () => `<body data-ops-view="loss-review" data-session-expires-at="${Math.floor(Date.now() / 1000) + 600}"><div data-inline-loss-editor tabindex="-1"><section id="loss-decision-history" tabindex="-1"><h2>Decision history (2)</h2></section></div></body>`,
    })
    window.eval(OPS_CLIENT_SCRIPT)
    document.querySelector('[data-open-loss-history]')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await settle()
    expect(document.activeElement?.id).toBe('loss-decision-history')
  })

  it('shows only the fields for the selected correction outcome and preserves drafts when switching', () => {
    document.body.insertAdjacentHTML('beforeend', `<form data-correction-form>
      <select name="outcome"><option>Unknown</option><option>Lost</option><option>On hold</option><option>RG declined / no quote</option></select>
      <textarea name="explanation">My review note</textarea><input name="nextCheck" type="date">
      <fieldset data-review-outcomes="Lost"><input name="clientReason" value="Price / budget"></fieldset>
      <fieldset data-review-outcomes="RG declined / no quote"><input name="internalReason" value="Outside scope"></fieldset>
      <fieldset data-review-outcomes="Lost|On hold|RG declined / no quote"><input name="evidenceBasis" value="Client-confirmed"></fieldset>
    </form>`)
    window.eval(OPS_CLIENT_SCRIPT)
    const form = document.querySelector<HTMLFormElement>('[data-correction-form]')!
    const outcome = form.elements.namedItem('outcome') as HTMLSelectElement
    const next = form.elements.namedItem('nextCheck') as HTMLInputElement
    expect([...form.querySelectorAll('fieldset')].every(fieldset => fieldset.hidden && fieldset.disabled)).toBe(true)
    expect(new FormData(form).has('evidenceBasis')).toBe(false)
    const choose = (value: string) => { outcome.value = value; outcome.dispatchEvent(new Event('change')) }
    choose('Lost')
    expect(new FormData(form).get('clientReason')).toBe('Price / budget')
    expect(new FormData(form).has('internalReason')).toBe(false)
    choose('On hold')
    expect(next.required).toBe(true)
    expect(new FormData(form).has('clientReason')).toBe(false)
    choose('RG declined / no quote')
    expect(next.required).toBe(false)
    expect(new FormData(form).get('internalReason')).toBe('Outside scope')
    choose('Lost')
    expect(new FormData(form).get('clientReason')).toBe('Price / budget')
    expect(new FormData(form).get('explanation')).toBe('My review note')
  })

  it('opens exact material descriptions on hover, focus and tap outside the scrolling table', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div class="table-scroll"><button type="button" data-preview-trigger aria-controls="material" aria-expanded="false">Shwr</button><div id="material" data-preview-panel role="dialog" tabindex="-1" hidden><p>Exact source description</p><button data-preview-close>Close</button></div></div>')
    window.eval(OPS_CLIENT_SCRIPT)
    const trigger = document.querySelector<HTMLButtonElement>('[data-preview-trigger]')!
    const panel = document.getElementById('material')!
    expect(panel.parentElement).toBe(document.body)
    trigger.dispatchEvent(new Event('pointerenter'))
    expect(panel.hidden).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    trigger.dispatchEvent(new Event('pointerleave'))
    await vi.advanceTimersByTimeAsync(201)
    expect(panel.hidden).toBe(true)
    trigger.focus()
    expect(panel.hidden).toBe(false)
    trigger.click()
    expect(document.activeElement).toBe(panel)
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(trigger)
    trigger.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    expect(panel.hidden).toBe(false)
    window.dispatchEvent(new Event('resize'))
    expect(panel.hidden).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('removes preview window listeners and timers when signed navigation replaces the body', async () => {
    document.body.insertAdjacentHTML('beforeend', '<button type="button" data-preview-trigger aria-controls="material">Shwr</button><div id="material" data-preview-panel hidden>Exact source</div><form action="http://localhost:3000/api/ops-dashboard/view" data-test-nav><button>Next</button></form>')
    const remove = vi.spyOn(window, 'removeEventListener')
    window.eval(OPS_CLIENT_SCRIPT)
    document.querySelector('[data-preview-trigger]')!.dispatchEvent(new Event('pointerenter'))
    document.querySelector('[data-preview-trigger]')!.dispatchEvent(new Event('pointerleave'))
    fetchMock.mockResolvedValueOnce({ status: 200, ok: true, headers: new Headers({ 'content-type': 'text/html' }), text: async () => `<body data-ops-view="home" data-session-expires-at="${Math.floor(Date.now() / 1000) + 600}"><h1>Replaced</h1></body>` })
    document.querySelector('[data-test-nav]')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await settle()
    expect(document.getElementById('material')).toBeNull()
    expect(remove.mock.calls.some(([name]) => name === 'scroll')).toBe(true)
    expect(remove.mock.calls.some(([name]) => name === 'resize')).toBe(true)
    await vi.advanceTimersByTimeAsync(201)
    expect(document.querySelector('h1')?.textContent).toBe('Replaced')
  })

  it('checks stored publication by body-only session POST and reloads only on a changed version', async () => {
    window.eval(OPS_CLIENT_SCRIPT)
    await vi.advanceTimersByTimeAsync(30000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://localhost:3000/api/ops-dashboard/view')
    expect(options.credentials).toBe('omit')
    expect(String(options.body)).toContain('session=signed-session')
    expect(String(options.body)).toContain('command=version')
    expect(submit).not.toHaveBeenCalled()
    fetchMock.mockResolvedValueOnce({ status: 200, ok: true, json: async () => ({ version: 'publication-two' }) })
    fetchMock.mockResolvedValueOnce({ status: 200, ok: true, headers: new Headers({ 'content-type': 'text/html' }), text: async () => `<html><head><title>Updated Work Orders</title></head><body data-ops-view="work-orders" data-source-version="publication-two" data-session-expires-at="${Math.floor(Date.now() / 1000) + 600}"><h1>New publication</h1><script>window.untrustedResponseRan=true</script></body></html>` })
    await vi.advanceTimersByTimeAsync(30000)
    expect(document.querySelector('h1')?.textContent).toBe('New publication')
    expect(document.title).toBe('Updated Work Orders')
    expect(document.querySelector('script')).toBeNull()
    expect(submit).not.toHaveBeenCalled()
  })

  it('does not poll a hidden page or dispatch an update while checking versions', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    window.eval(OPS_CLIENT_SCRIPT)
    await vi.advanceTimersByTimeAsync(60000)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
  })

  it('retains a loss detail draft and reports new source data without replacing the page', async () => {
    page('loss-detail', true)
    fetchMock.mockResolvedValueOnce({ status: 200, ok: true, json: async () => ({ version: 'new-source' }) })
    window.eval(OPS_CLIENT_SCRIPT)
    await vi.advanceTimersByTimeAsync(30000)
    expect(submit).not.toHaveBeenCalled()
    expect(document.querySelector('textarea')?.value).toBe('My unsaved evidence notes')
    expect(document.querySelector('[data-ops-status]')?.textContent).toContain('draft is retained')
  })

  it('sends an explicit update once and keeps uncertain acceptance visible without retrying', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Network interrupted'))
    window.eval(OPS_CLIENT_SCRIPT)
    const form = document.querySelector<HTMLFormElement>('[data-ops-refresh]')!
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await settle()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-ops-status]')?.textContent).toContain('could not be confirmed')
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)).toContain('command=refresh-work-orders')
  })

  it('retains the draft and disables actions on an expired session without a login prompt', async () => {
    page('loss-detail', true)
    document.body.dataset.sessionExpiresAt = String(Math.floor(Date.now() / 1000) + 1)
    window.eval(OPS_CLIENT_SCRIPT)
    await vi.advanceTimersByTimeAsync(1000)
    expect(document.querySelector('textarea')?.value).toBe('My unsaved evidence notes')
    expect([...document.querySelectorAll('button')].every(button => button.disabled)).toBe(true)
    expect(document.querySelector('[data-ops-status]')?.textContent).toContain('reopen RGTools from ServiceM8')
    expect(submit).not.toHaveBeenCalled()
  })

  it('retains actual typed evidence when a preview request is denied by the server', async () => {
    page('loss-detail', true)
    fetchMock.mockResolvedValueOnce({ status: 403, ok: false })
    window.eval(OPS_CLIENT_SCRIPT)
    const form = document.querySelector<HTMLFormElement>('.review-form')!
    form.querySelector('textarea')!.value = 'Evidence entered after opening the review'
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await settle()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(document.querySelector('textarea')?.value).toBe('Evidence entered after opening the review')
    expect(document.querySelector('[data-ops-status]')?.textContent).toContain('reopen RGTools from ServiceM8')
    expect(form.querySelector('button')?.disabled).toBe(true)
    expect(submit).not.toHaveBeenCalled()
  })

  it('retains editable evidence after a network failure without automatically resubmitting', async () => {
    page('loss-detail', true)
    fetchMock.mockRejectedValueOnce(new Error('Interrupted response'))
    window.eval(OPS_CLIENT_SCRIPT)
    document.querySelector<HTMLFormElement>('.review-form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await settle()
    expect(document.querySelector('textarea')?.value).toBe('My unsaved evidence notes')
    expect(document.querySelector('[data-ops-status]')?.textContent).toContain('draft is retained')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('moves a native launch to the approved endpoint through a body-only POST', () => {
    document.body.insertAdjacentHTML('beforeend', '<form method="post" hidden data-ops-bootstrap action="https://www.rgtools.co.nz/api/ops-dashboard/view"><input name="session" value="signed-session"><input name="command" value="navigate"><input name="view" value="home"></form>')
    window.eval(OPS_CLIENT_SCRIPT)
    expect(submit).toHaveBeenCalledTimes(1)
    const form = submit.mock.instances[0] as HTMLFormElement
    expect(form.action).toBe('https://www.rgtools.co.nz/api/ops-dashboard/view')
    expect(new FormData(form).get('session')).toBe('signed-session')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
