import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import worker from '../index'

const mockSql = vi.hoisted(() => Object.assign(vi.fn(), { transaction: vi.fn() }))
vi.mock('@neondatabase/serverless', () => ({ neon: () => mockSql }))

const SHA = '4dfcc13db74c97192b086e1fba7abc10e1f1949183c1fdaed392870cbc67b2ef'
const ORIGIN = 'https://quotes.royalglass.example'
const CODE = 'Pilot123'
const JOB = 'dddddddd-bbbb-4eee-8fff-cccccccccccc'
const PASSWORD = 'sample-long-password-for-pilot-tests'
const KEY = `quotes/${CODE}/proposal/r260208/${SHA}.html`
const row = () => ({
  id: 'aaaaaaaa-bbbb-4eee-8fff-cccccccccccc',
  token: 'bbbbbbbb-bbbb-4eee-8fff-cccccccccccc',
  servicem8_uuid: JOB,
  work_order_id: 'R260208',
  pdf_storage_key: KEY,
  archived_at: null,
  expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
  email_gate_enabled: true,
  email_gate_has_recipients: true,
  client_name: 'Do not show on locked screen',
  job_description: 'Test job only',
})

const get = vi.fn()
function env(overrides: Record<string, unknown> = {}) {
  return {
    DATABASE_URL: 'postgresql://unit-test',
    GATE_HMAC_SECRET: 'test-only-signing-secret-32-characters',
    RGTOOLS_PROPOSAL_PILOT_JOB_UUID: JOB,
    RGTOOLS_PROPOSAL_PILOT_PASSWORD: PASSWORD,
    QUOTES_BUCKET: { get },
    ...overrides,
  } as unknown as Parameters<typeof worker.fetch>[1]
}

function request(path = '', init?: RequestInit, code = CODE) {
  return new Request(`${ORIGIN}/q/${code}${path}`, init)
}

function unlock(password = PASSWORD, origin = ORIGIN) {
  return worker.fetch(request('/proposal-unlock', {
    method: 'POST', headers: { Origin: origin },
    body: new URLSearchParams({ password }),
  }), env())
}

async function readProof() {
  mockSql.mockResolvedValueOnce([row()])
  const unlocked = await unlock()
  expect(unlocked.status).toBe(303)
  expect(unlocked.headers.get('Location')).toBe(`/q/${CODE}`)
  const cookie = unlocked.headers.get('Set-Cookie')!
  expect(cookie).toContain('Secure; SameSite=Strict')
  expect(cookie).toContain('HttpOnly')
  expect(cookie).toContain(`Path=/q/${CODE}; Max-Age=1800`)
  return cookie.split(';')[0]
}

function action(cookie: string, body: string, origin = ORIGIN) {
  return worker.fetch(request('/proposal-event', {
    method: 'POST', headers: { Cookie: cookie, Origin: origin }, body,
  }), env())
}

beforeEach(() => {
  mockSql.mockReset()
  mockSql.transaction.mockReset()
  get.mockReset()
})

describe('one-job R260208 proposal viewer', () => {
  it('shows only a no-store password screen before unlock and starts no event', async () => {
    mockSql.mockResolvedValueOnce([row()])
    const response = await worker.fetch(request(), env())
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
    expect(response.headers.get('Referrer-Policy')).toBe('same-origin')
    const html = await response.text()
    expect(html).toContain('/proposal-unlock')
    expect(html).not.toMatch(/Do not show|Test job only|pdf\.min|iframe|R260208/)
    expect(get).not.toHaveBeenCalled()
    expect(mockSql.transaction).not.toHaveBeenCalled()
  })

  it('requires the correct password, same origin and the exact pilot job and key', async () => {
    mockSql.mockResolvedValueOnce([row()])
    expect((await unlock('incorrect')).status).toBe(403)
    mockSql.mockResolvedValueOnce([row()])
    expect((await unlock(PASSWORD, 'https://unrelated.example')).status).toBe(403)
    mockSql.mockResolvedValueOnce([{ ...row(), work_order_id: 'R261316' }])
    expect((await unlock()).status).toBe(404)
    mockSql.mockResolvedValueOnce([row()])
    expect((await worker.fetch(request(), env({ RGTOOLS_PROPOSAL_PILOT_JOB_UUID: undefined }))).status).toBe(404)
    mockSql.mockResolvedValueOnce([{ ...row(), pdf_storage_key: KEY.replace(SHA, 'different-asset') }])
    expect((await worker.fetch(request(), env())).status).toBe(404)
    mockSql.mockResolvedValueOnce([{ ...row(), expires_at: null }])
    expect((await worker.fetch(request(), env())).status).toBe(404)
    expect(get).not.toHaveBeenCalled()
  })

  it('never exposes tagged HTML through the PDF endpoint and rejects expired or archived proposals', async () => {
    mockSql.mockResolvedValueOnce([row()])
    expect((await worker.fetch(request('/pdf'), env())).status).toBe(404)
    mockSql.mockResolvedValueOnce([{ ...row(), expires_at: new Date(0) }])
    expect((await worker.fetch(request(), env())).status).toBe(410)
    mockSql.mockResolvedValueOnce([{ ...row(), archived_at: new Date() }])
    expect((await action('', 'open')).status).toBe(404)
    expect(get).not.toHaveBeenCalled()
  })

  it('rejects a tampered artifact after successful unlock and returns no artifact bytes', async () => {
    const cookie = await readProof()
    const altered = await new Response('<html><body>Wrong proposal</body></html>').arrayBuffer()
    get.mockResolvedValueOnce({ size: altered.byteLength, arrayBuffer: async () => altered })
    mockSql.mockResolvedValueOnce([row()])
    const response = await worker.fetch(request('', { headers: { Cookie: cookie } }), env())
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('Wrong proposal')
    expect(get).toHaveBeenCalledWith(KEY)
  })

  it('fails a proof minted for another code, expired proof, or rotated password', async () => {
    const cookie = await readProof()
    const otherCode = 'Other123'
    mockSql.mockResolvedValueOnce([{ ...row(), pdf_storage_key: KEY.replace(CODE, otherCode) }])
    const other = await worker.fetch(request('', { headers: { Cookie: cookie } }, otherCode), env())
    expect(await other.text()).toContain('/proposal-unlock')
    mockSql.mockResolvedValueOnce([row()])
    const expired = cookie.replace(/\.\d{10}\./, '.1600000000.')
    expect((await action(expired, 'open')).status).toBe(403)
    mockSql.mockResolvedValueOnce([row()])
    const rotated = await worker.fetch(request('', { headers: { Cookie: cookie } }), env({
      RGTOOLS_PROPOSAL_PILOT_PASSWORD: PASSWORD + 'rotated',
    }))
    expect(await rotated.text()).toContain('/proposal-unlock')
    expect(get).not.toHaveBeenCalled()
  })

  it('keeps the existing PDF response and bytes for an ordinary quote', async () => {
    mockSql.mockResolvedValueOnce([{ ...row(), pdf_storage_key: 'quotes/past/quote.pdf',
      email_gate_enabled: false, email_gate_has_recipients: false }])
    get.mockResolvedValueOnce({ body: '%PDF-existing-quote' })
    const res = await worker.fetch(request('/pdf'), env())
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(await res.text()).toBe('%PDF-existing-quote')
  })

  it('records only the two supported events using a session-idempotent serialized insert', async () => {
    const cookie = await readProof()
    mockSql.mockResolvedValueOnce([row()])
    expect((await action('', 'open')).status).toBe(403)
    mockSql.mockResolvedValueOnce([row()])
    expect((await action(cookie, 'open', 'https://unrelated.example')).status).toBe(403)
    mockSql.mockResolvedValueOnce([row()])
    expect((await action(cookie, 'accept')).status).toBe(400)
    expect(mockSql.transaction).not.toHaveBeenCalled()

    // Emulate the one-transaction SQL predicate for an in-memory event ledger.
    const stored = new Set<string>()
    mockSql.mockImplementation((strings: TemplateStringsArray, ...args: unknown[]) => {
      const sql = strings.join('?')
      return sql.includes('FROM quotes\n    WHERE short_code') ? Promise.resolve([row()]) : { sql, args }
    })
    mockSql.transaction.mockImplementation(async ([lock, write]) => {
      expect(lock.sql).toMatch(/pg_advisory_xact_lock/)
      expect(write.sql).toMatch(/AND NOT EXISTS[\s\S]*session_id = \?::uuid AND event_type/)
      expect(write.sql).toMatch(/archived_at IS NULL AND expires_at > NOW/)
      expect(write.sql).toContain("'proposal-pilot'")
      expect(write.sql).not.toMatch(/user_agent_hash|INSERT INTO quote_events[^\n]*\bip\b/)
      stored.add(write.args.slice(0, 3).join(':'))
    })
    expect((await action(cookie, 'open')).status).toBe(204)
    expect((await action(cookie, 'quote-details')).status).toBe(204)
    expect((await action(cookie, 'quote-details')).status).toBe(204)
    expect([...stored].map(key => key.slice(key.lastIndexOf(':') + 1))).toEqual(['open', 'page_view'])
  })

  it.skipIf(!process.env.TEST_R260208_APPROVED_HTML)('opens the exact approved interactive HTML after password and exposes only a narrow bridge', async () => {
    const cookie = await readProof()
    const bytes = await readFile(process.env.TEST_R260208_APPROVED_HTML!)
    const arrayBuffer = Uint8Array.from(bytes).buffer
    get.mockResolvedValueOnce({ size: bytes.length, arrayBuffer: async () => arrayBuffer })
    mockSql.mockResolvedValueOnce([row()])
    const response = await worker.fetch(request('', { headers: { Cookie: cookie } }), env())
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('sandbox="allow-scripts allow-modals allow-top-navigation-by-user-activation"')
    expect(html).toContain('frame.srcdoc = ')
    expect(html).toContain('11,226.30')
    expect(html).toContain("event.source !== frame.contentWindow || event.origin !== 'null'")
    expect(html).toContain("parent.postMessage('rg-proposal-open', '*')")
    expect(html).toContain('a[href=\\"#quote-details\\"]')
    expect(html).not.toContain('pdf.min')

    mockSql.mockImplementation((strings: TemplateStringsArray, ...args: unknown[]) => {
      const sql = strings.join('?')
      return sql.includes('FROM quotes\n    WHERE short_code') ? Promise.resolve([row()]) : { sql, args }
    })
    const written: string[] = []
    mockSql.transaction.mockImplementation(async ([, write]) => { written.push(write.args[2]) })
    const frame = { contentWindow: {}, srcdoc: '' }
    const listeners = new Map<string, (event: unknown) => void>()
    const requests: Promise<Response>[] = []
    const shellScript = html.match(/<script>([\s\S]+)<\/script>/)![1]
    runInNewContext(shellScript, {
      document: { getElementById: () => frame },
      window: { addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn) },
      fetch: (_path: string, { body }: { body: string }) => {
        const response = action(cookie, body)
        requests.push(response)
        return response
      },
    })
    const onMessage = listeners.get('message')!
    onMessage({ source: {}, origin: 'null', data: 'rg-proposal-details' })
    onMessage({ source: frame.contentWindow, origin: ORIGIN, data: 'rg-proposal-details' })
    expect(requests).toHaveLength(0)
    const childListeners = new Map<string, (event: unknown) => void>()
    class SectionLink {
      closest(selector: string) { return selector === 'a[href="#quote-details"]' ? this : null }
    }
    const childBridge = frame.srcdoc.match(/<script>(document\.addEventListener\('click',[\s\S]*?)<\/script>/)![1]
    function listen(type: string, fn: (event: unknown) => void) { childListeners.set(type, fn) }
    runInNewContext(childBridge, {
      Element: SectionLink,
      document: { addEventListener: listen },
      window: { addEventListener: listen },
      parent: { postMessage: (data: string) => onMessage({ source: frame.contentWindow, origin: 'null', data }) },
    })
    childListeners.get('load')!({})
    childListeners.get('click')!({ target: new SectionLink(), isTrusted: false })
    childListeners.get('click')!({ target: new SectionLink(), isTrusted: true })
    expect((await Promise.all(requests)).map(res => res.status)).toEqual([204, 204])
    expect(written).toEqual(['open', 'page_view'])
  })
})
