import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import worker from '../index'

const mockSqlFn = vi.hoisted(() => vi.fn())
vi.mock('@neondatabase/serverless', () => ({ neon: () => mockSqlFn }))

const SECRET = 'test-gate-secret-key-32-bytes-xx'
const QUOTE_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const OTHER_QUOTE_ID = 'ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee'
const CODE = 'abc123'

function makeEnv(overrides: Record<string, unknown> = {}) {
  return {
    DATABASE_URL: 'postgresql://test',
    GATE_HMAC_SECRET: SECRET,
    QUOTES_BUCKET: {
      get: vi.fn().mockResolvedValue({ body: new ReadableStream() }),
    },
    ...overrides,
  } as unknown as Parameters<typeof worker.fetch>[1]
}

const gatedQuoteRow = {
  id: QUOTE_ID,
  token: 'cccccccc-dddd-1eee-8fff-000000000000',
  pdf_storage_key: 'quotes/test.pdf',
  expires_at: null,
  archived_at: null,
  email_gate_enabled: true,
  email_gate_has_recipients: true,
  client_name: 'Test Client',
  job_description: null,
}

const ungatedQuoteRow = {
  ...gatedQuoteRow,
  email_gate_enabled: false,
  email_gate_has_recipients: false,
}

async function signProof(quoteId: string, secret: string, offsetMs = 0): Promise<string> {
  const expiresAt = Date.now() + 24 * 60 * 60 * 1000 + offsetMs
  const payload = `${quoteId}:${expiresAt}`
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))
  const b64 = btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${payload}.${b64}`
}

function pdfRequest(code: string, cookieValue?: string) {
  const headers: HeadersInit = {}
  if (cookieValue) headers['Cookie'] = `rg_gate=${cookieValue}`
  return new Request(`http://localhost/q/${code}/pdf`, { headers })
}

beforeEach(() => {
  mockSqlFn.mockReset()
})

it('binds viewer beacons to the loaded PDF key without exposing that key', async () => {
  mockSqlFn.mockResolvedValueOnce([ungatedQuoteRow]).mockResolvedValueOnce([])
  const response = await worker.fetch(new Request(`http://localhost/q/${CODE}`), makeEnv())
  expect(response.status).toBe(200)
  const html = await response.text()
  expect(html).toMatch(/var PDF_REVISION_FINGERPRINT = "[a-f0-9]{64}"/)
  expect(html).toContain('payload.pdfRevisionFingerprint = PDF_REVISION_FINGERPRINT')
  expect(html).not.toContain(ungatedQuoteRow.pdf_storage_key)
})

it('tracks the replacement PDF if a gated quote changes before the first PDF request', async () => {
  const get = vi.fn().mockResolvedValue({ body: 'Replacement PDF' })
  const env = makeEnv({ QUOTES_BUCKET: { get } })
  mockSqlFn.mockResolvedValueOnce([gatedQuoteRow]).mockResolvedValueOnce([])
  const html = await (await worker.fetch(new Request(`https://viewer.example/q/${CODE}`), env)).text()
  const initialRevision = html.match(/var PDF_REVISION_FINGERPRINT = "([a-f0-9]{64})"/)?.[1]
  expect(initialRevision).toBeTruthy()

  const proof = await signProof(QUOTE_ID, SECRET)
  const replacementKey = 'quotes/test/replacement.pdf'
  mockSqlFn.mockResolvedValue([{ ...gatedQuoteRow, pdf_storage_key: replacementKey }])
  const request = async (url: string, init?: RequestInit) => worker.fetch(new Request(`https://viewer.example${url}`, {
    ...init, headers: { Cookie: `rg_gate=${proof}` },
  }), env)
  const unverified = await worker.fetch(new Request(`https://viewer.example/q/${CODE}/pdf?revision=${initialRevision}`), env)
  expect(unverified.status).toBe(403)
  expect(unverified.headers.has('X-RG-Quote-Revision')).toBe(false)

  const seen: Array<{ url: string; revision: string | null }> = []
  const pdfjsLib = { getDocument: ({ url }: { url: string }) => ({ promise: (async () => {
    const response = await request(url)
    seen.push({ url, revision: response.headers.get('X-RG-Quote-Revision') })
    if (!response.ok) throw Object.assign(new Error('Unexpected PDF response'), { status: response.status })
    expect(await response.text()).toBe('Replacement PDF')
    return { numPages: 1 }
  })() }) }
  const beacon = vi.fn()
  const loadingEl = { textContent: '' }
  const script = html.slice(html.indexOf('    function trackedPdfUrl()'), html.indexOf('    function showGateError('))
  const context = {
    PDF_URL: `/q/${CODE}/pdf`, PDF_REVISION_FINGERPRINT: initialRevision,
    pdfjsLib, fetch: request, initialized: false, loadingEl, total: 0, pdf: null,
    updatePageLabel: vi.fn(), setupFeatureButtons: vi.fn(), renderAllPages: vi.fn(), capture: beacon,
  }
  await runInNewContext(`${script}\nfunction beacon(event) { capture(event, PDF_REVISION_FINGERPRINT); }\ninitViewer();`, context)
  expect(seen).toHaveLength(2)
  expect(seen[0].url).toContain(`revision=${initialRevision}`)
  expect(seen[1].url).toContain(`revision=${seen[1].revision}`)
  expect(seen[1].revision).not.toBe(initialRevision)
  expect(beacon.mock.calls).toEqual([[{ event: 'open' }, seen[1].revision]])
  expect(get.mock.calls).toEqual([[replacementKey]])
  expect(loadingEl.textContent).toBe('')
})

describe('MT-67: PDF gate server-side enforcement', () => {
  describe('gated quote without proof', () => {
    it('returns 403 with no Cookie header', async () => {
      mockSqlFn.mockResolvedValueOnce([gatedQuoteRow])
      const res = await worker.fetch(pdfRequest(CODE), makeEnv())
      expect(res.status).toBe(403)
    })

    it('returns 403 with a tampered proof', async () => {
      mockSqlFn.mockResolvedValueOnce([gatedQuoteRow])
      const res = await worker.fetch(pdfRequest(CODE, 'tampered-value'), makeEnv())
      expect(res.status).toBe(403)
    })

    it('returns 403 when GATE_HMAC_SECRET is not set', async () => {
      mockSqlFn.mockResolvedValueOnce([gatedQuoteRow])
      const res = await worker.fetch(pdfRequest(CODE), makeEnv({ GATE_HMAC_SECRET: '' }))
      expect(res.status).toBe(403)
    })
  })

  describe('gated quote with valid proof', () => {
    it('returns 200 and streams PDF bytes', async () => {
      mockSqlFn.mockResolvedValueOnce([gatedQuoteRow])
      const proof = await signProof(QUOTE_ID, SECRET)
      const res = await worker.fetch(pdfRequest(CODE, proof), makeEnv())
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('application/pdf')
    })
  })

  describe('cross-quote proof rejection', () => {
    it('rejects a valid proof minted for a different quote', async () => {
      mockSqlFn.mockResolvedValueOnce([{ ...gatedQuoteRow, id: OTHER_QUOTE_ID }])
      const proof = await signProof(QUOTE_ID, SECRET)
      const res = await worker.fetch(pdfRequest(CODE, proof), makeEnv())
      expect(res.status).toBe(403)
    })
  })

  describe('ungated quote', () => {
    it('serves PDF without any cookie', async () => {
      mockSqlFn.mockResolvedValueOnce([ungatedQuoteRow])
      const res = await worker.fetch(pdfRequest(CODE), makeEnv())
      expect(res.status).toBe(200)
    })

    it('uses the currently published PDF if a refresh retired the key just read', async () => {
      const newKey = 'quotes/test/new.pdf'
      mockSqlFn.mockResolvedValueOnce([ungatedQuoteRow]).mockResolvedValueOnce([{ ...ungatedQuoteRow, pdf_storage_key: newKey }])
      const get = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ body: 'Replacement PDF' })
      const res = await worker.fetch(pdfRequest(CODE), makeEnv({ QUOTES_BUCKET: { get } }))
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type')).toBe('application/pdf')
      expect(await res.text()).toBe('Replacement PDF')
      expect(get.mock.calls).toEqual([[ungatedQuoteRow.pdf_storage_key], [newKey]])
    })

    it('rechecks customer access before using a replacement PDF', async () => {
      mockSqlFn.mockResolvedValueOnce([ungatedQuoteRow]).mockResolvedValueOnce([{ ...gatedQuoteRow, pdf_storage_key: 'quotes/test/new.pdf' }])
      const get = vi.fn().mockResolvedValueOnce(null)
      const res = await worker.fetch(pdfRequest(CODE), makeEnv({ QUOTES_BUCKET: { get } }))
      expect(res.status).toBe(403)
      expect(get.mock.calls).toEqual([[ungatedQuoteRow.pdf_storage_key]])
    })

    it('stops after one reread if the current key is still missing', async () => {
      mockSqlFn.mockResolvedValueOnce([ungatedQuoteRow]).mockResolvedValueOnce([ungatedQuoteRow])
      const get = vi.fn().mockResolvedValueOnce(null)
      const res = await worker.fetch(pdfRequest(CODE), makeEnv({ QUOTES_BUCKET: { get } }))
      expect(res.status).toBe(404)
      expect(get.mock.calls).toEqual([[ungatedQuoteRow.pdf_storage_key]])
      expect(mockSqlFn).toHaveBeenCalledTimes(2)
    })
  })

  describe('gate endpoint sets proof cookie on success', () => {
    it('Set-Cookie header contains rg_gate proof scoped to the quote PDF path', async () => {
      const recipientRows = [
        { quote_id: QUOTE_ID, recipient_id: 'recip-uuid', email: 'allowed@example.com' },
      ]
      mockSqlFn
        .mockResolvedValueOnce(recipientRows)
        .mockResolvedValueOnce([])

      const res = await worker.fetch(
        new Request(`http://localhost/q/${CODE}/gate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'allowed@example.com',
            sessionId: 'aaaaaaaa-bbbb-1ccc-8ddd-111111111111',
            token: gatedQuoteRow.token,
          }),
        }),
        makeEnv(),
      )

      expect(res.status).toBe(200)
      const cookie = res.headers.get('Set-Cookie') ?? ''
      expect(cookie).toContain('rg_gate=')
      expect(cookie).toContain('HttpOnly')
      expect(cookie).toContain('SameSite=Strict')
      expect(cookie).toContain(`Path=/q/${CODE}/pdf`)
    })
  })
})
