import { neon } from '@neondatabase/serverless'

const ARTIFACT_SHA = '4dfcc13db74c97192b086e1fba7abc10e1f1949183c1fdaed392870cbc67b2ef'
const COOKIE = '__Secure-rg_proposal'
const PROOF_SECONDS = 30 * 60
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const encoder = new TextEncoder()

export interface ProposalEnvironment {
  DATABASE_URL: string
  QUOTES_BUCKET: R2Bucket
  GATE_HMAC_SECRET: string
  RGTOOLS_PROPOSAL_PILOT_JOB_UUID?: string
  RGTOOLS_PROPOSAL_PILOT_PASSWORD?: string
}

interface ProposalQuote {
  id: string
  pdf_storage_key: string | null
  expires_at: string | Date | null
  servicem8_uuid: string
  work_order_id: string | null
}

export function isProposalKey(key: string | null): boolean {
  return key != null && /\/proposal(?:\/|$)|\.html?$/i.test(key)
}

function basePath(code: string): string {
  return `/q/${code}`
}

function keyFor(code: string): string {
  return `quotes/${code}/proposal/r260208/${ARTIFACT_SHA}.html`
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function formatHtml(body: string | null, status = 200): Response {
  return new Response(body, { status, headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'self'; frame-src 'self' about:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  } })
}

function gateHtml(code: string, invalid = false): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Royal Glass | Proposal review</title>
<style>body{background:#FAFAFB;color:#000F23;font:1rem system-ui,sans-serif;margin:0;padding:clamp(1rem,5vw,3rem)}main{max-width:32rem;margin:8vh auto}label,input,button{display:block}input,button{border:1px solid #000F23;border-radius:3px;font:inherit;margin:0.5rem 0;padding:.65rem}button{background:#F59825;color:#000F23;font-weight:600}input{width:min(100%,24rem);box-sizing:border-box}</style>
<main><h1>Royal Glass proposal review</h1><p>Enter the password for this draft.</p>${invalid ? '<p role="alert">Incorrect password. Try again.</p>' : ''}
<form method="post" action="${basePath(code)}/proposal-unlock"><label for="password">Password</label><input type="password" id="password" name="password" autocomplete="current-password" maxlength="128" required><button type="submit">Open proposal</button></form></main></html>`
}

const bridge = `<script>document.addEventListener('click', function(event) {
  var link = event.target instanceof Element && event.target.closest('a[href="#quote-details"]');
  if (event.isTrusted && link) parent.postMessage('rg-proposal-details', '*');
});
window.addEventListener('load', function() {
  parent.postMessage('rg-proposal-open', '*');
}, {once:true});</script>`

function viewerHtml(code: string, html: string): string {
  const srcdoc = html.replace(/<\/body>/i, () => bridge + '</body>')
  const eventPath = `${basePath(code)}/proposal-event`
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Royal Glass | Proposal review</title>
<style>html,body,iframe{height:100%;width:100%;margin:0;border:0;display:block}body{overflow:hidden}</style>
<iframe title="Royal Glass interactive proposal draft" id="proposal" sandbox="allow-scripts allow-modals allow-top-navigation-by-user-activation"></iframe>
<script>
var frame = document.getElementById('proposal');
function record(event) {
  return fetch(${JSON.stringify(eventPath)}, {method:'POST', headers:{'Content-Type':'text/plain'}, body:event, credentials:'same-origin', keepalive:true})
    .catch(function(){ /* The proposal remains available if tracking fails. */ });
}
window.addEventListener('message', function(event) {
  if (event.source !== frame.contentWindow || event.origin !== 'null') return;
  if (event.data === 'rg-proposal-open') record('open');
  if (event.data === 'rg-proposal-details') record('quote-details');
});
frame.srcdoc = ${JSON.stringify(srcdoc).replace(/</g, '\\u003c')};
</script></html>`
}

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('')
}

async function passwordMatches(candidate: string, expected: string): Promise<boolean> {
  const [left, right] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(candidate)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ])
  const b = new Uint8Array(right)
  const difference = new Uint8Array(left).reduce((all, byte, index) => all | (byte ^ b[index]), 0)
  return difference === 0
}

async function proposalHmac(env: ProposalEnvironment): Promise<CryptoKey> {
  // Changing the pilot password also invalidates old proofs.
  const material = JSON.stringify(['rg-proposal-r260208-v1', env.GATE_HMAC_SECRET, env.RGTOOLS_PROPOSAL_PILOT_PASSWORD])
  return crypto.subtle.importKey('raw', encoder.encode(material), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

function proofContext(code: string, quote: ProposalQuote, session: string, expires: number) {
  return encoder.encode(JSON.stringify([code, quote.id, quote.servicem8_uuid, ARTIFACT_SHA, session, expires]))
}

async function signProof(code: string, quote: ProposalQuote, env: ProposalEnvironment): Promise<string> {
  const session = crypto.randomUUID()
  const expires = Math.floor(Date.now() / 1000) + PROOF_SECONDS
  const signature = await crypto.subtle.sign('HMAC', await proposalHmac(env), proofContext(code, quote, session, expires))
  return `${session}.${expires}.${bytesToHex(signature)}`
}

async function verifiedSession(request: Request, code: string, quote: ProposalQuote, env: ProposalEnvironment): Promise<string | null> {
  const cookie = (request.headers.get('Cookie') ?? '').split(';').map(value => value.trim()).find(value => value.startsWith(`${COOKIE}=`))
  if (!cookie) return null
  const [session, ttl, hex, extra] = cookie.slice(COOKIE.length + 1).split('.')
  if (extra !== undefined || !UUID.test(session) || !/^\d{10}$/.test(ttl) || !/^[a-f0-9]{64}$/.test(hex)) return null
  const expires = Number(ttl)
  const now = Math.floor(Date.now() / 1000)
  if (expires <= now || expires > now + PROOF_SECONDS) return null
  const signature = Uint8Array.from(hex.match(/../g)!, byte => parseInt(byte, 16))
  return await crypto.subtle.verify('HMAC', await proposalHmac(env), signature, proofContext(code, quote, session, expires)) ? session : null
}

async function readBoundedBody(request: Request, limit: number): Promise<string | null> {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > limit) {
        await reader.cancel()
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

async function recordEvent(env: ProposalEnvironment, quote: ProposalQuote, session: string, action: 'open' | 'quote-details'): Promise<void> {
  const sql = neon(env.DATABASE_URL)
  const kind = action === 'open' ? 'open' : 'page_view'
  const opens = action === 'open' ? 1 : 0
  const page = action === 'quote-details' ? 1 : null
  // A later statement in this transaction sees the committed event of any earlier lock holder.
  await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtext(${quote.id}))`,
    sql`
      WITH recorded AS (
        INSERT INTO quote_events (quote_id, session_id, event_type, page_number, ip_hash)
        SELECT ${quote.id}::uuid, ${session}::uuid, ${kind}::event_type, ${page}::integer, 'proposal-pilot'
        WHERE EXISTS (SELECT 1 FROM quotes WHERE id = ${quote.id}::uuid
          AND servicem8_uuid = ${quote.servicem8_uuid} AND pdf_storage_key = ${quote.pdf_storage_key}
          AND archived_at IS NULL AND expires_at > NOW())
          AND NOT EXISTS (SELECT 1 FROM quote_events WHERE quote_id = ${quote.id}::uuid
            AND session_id = ${session}::uuid AND event_type = ${kind}::event_type)
        RETURNING quote_id
      )
      INSERT INTO quote_engagement (quote_id, total_opens, unique_sessions, max_page_number, last_opened_at, updated_at)
      SELECT quote_id, ${opens}::integer, ${opens}::integer, COALESCE(${page}::integer, 0),
        CASE WHEN ${opens}::integer = 1 THEN NOW() END, NOW() FROM recorded
      ON CONFLICT (quote_id) DO UPDATE SET
        total_opens = quote_engagement.total_opens + excluded.total_opens,
        unique_sessions = quote_engagement.unique_sessions + excluded.unique_sessions,
        max_page_number = greatest(quote_engagement.max_page_number, excluded.max_page_number),
        last_opened_at = coalesce(excluded.last_opened_at, quote_engagement.last_opened_at),
        updated_at = excluded.updated_at`,
  ], { isolationLevel: 'ReadCommitted' })
}

export async function serveProposal(
  request: Request,
  code: string,
  quote: ProposalQuote,
  env: ProposalEnvironment,
  route: 'view' | 'unlock' | 'event',
): Promise<Response> {
  const expires = quote.expires_at == null ? NaN : new Date(quote.expires_at).getTime()
  if (quote.work_order_id !== 'R260208' || !UUID.test(quote.servicem8_uuid) ||
      quote.servicem8_uuid.toLowerCase() !== env.RGTOOLS_PROPOSAL_PILOT_JOB_UUID?.toLowerCase() ||
      quote.pdf_storage_key !== keyFor(code) || !Number.isFinite(expires)) return formatHtml('', 404)
  if (expires <= Date.now()) return formatHtml('', 410)
  const secret = env.RGTOOLS_PROPOSAL_PILOT_PASSWORD
  if (!secret || !/^[!-~]{24,128}$/.test(secret) || !env.GATE_HMAC_SECRET || env.GATE_HMAC_SECRET.length < 24) return formatHtml('', 404)

  if (route !== 'view') {
    if (request.method !== 'POST') return formatHtml('', 405)
    if (request.headers.get('Origin') !== new URL(request.url).origin) return formatHtml('', 403)
  }
  if (route === 'unlock') {
    if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return formatHtml('', 415)
    const body = await readBoundedBody(request, 512)
    const password = body == null ? '' : new URLSearchParams(body).get('password') ?? ''
    if (password.length > 128 || !await passwordMatches(password, secret)) return formatHtml(gateHtml(code, true), 403)
    const proof = await signProof(code, quote, env)
    return new Response(null, { status: 303, headers: {
      Location: basePath(code),
      'Cache-Control': 'private, no-store',
      'Set-Cookie': `${COOKIE}=${proof}; HttpOnly; Secure; SameSite=Strict; Path=${basePath(code)}; Max-Age=${PROOF_SECONDS}`,
    } })
  }

  const session = await verifiedSession(request, code, quote, env)
  if (route === 'event') {
    if (!session) return formatHtml('', 403)
    if (request.headers.get('Content-Type')?.split(';')[0] !== 'text/plain') return formatHtml('', 415)
    const action = await readBoundedBody(request, 32)
    if (action !== 'open' && action !== 'quote-details') return formatHtml('', 400)
    await recordEvent(env, quote, session, action)
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (request.method === 'HEAD') return formatHtml(null)
  if (!session) return formatHtml(gateHtml(code))
  const object = await env.QUOTES_BUCKET.get(quote.pdf_storage_key)
  if (!object || object.size > 750_000) return formatHtml('', 404)
  const bytes = await object.arrayBuffer()
  if (bytes.byteLength > 750_000 || bytesToHex(await crypto.subtle.digest('SHA-256', bytes)) !== ARTIFACT_SHA) return formatHtml('', 404)
  const html = new TextDecoder().decode(bytes)
  if (!/<\/body>/i.test(html)) return formatHtml('', 404)
  return formatHtml(viewerHtml(code, html))
}
