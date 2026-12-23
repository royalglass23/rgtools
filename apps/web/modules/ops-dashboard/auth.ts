import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { EVIDENCE_BASES, OUTCOMES, UUID, isRecord, validEvidenceDate, type SaveDecisionInput } from '@/modules/loss-review/domain'
import type { OpsConfig } from './config'

const SESSION_SECONDS = 600
const MAX_PREVIEW_BYTES = 1024 * 1024
export interface OpsIdentity { accountUuid: string; staffUuid: string; userId: string }
export interface OpsSession extends OpsIdentity { nonce: string; expiresAt: number }
interface OpsLaunchIdentity { accountUuid: string; staffUuid: string; replayId: string; expiresAt: number }
export type OpsLaunch = OpsLaunchIdentity & (
  | { eventName: 'ops_dashboard_menu'; jobUuid?: undefined }
  | { eventName: 'ops_loss_review' | 'ops_get_quote_link'; jobUuid: string }
)
export type OpsQuoteIntent = { kind: 'create'; generateQuotePdf?: true; generateProposal?: true } | { kind: 'reactivate'; revision: string }
export interface OpsQuoteSession extends OpsIdentity {
  jobUuid: string
  expiresAt: number
  intent: OpsQuoteIntent | null
}

export class OpsAuthError extends Error {
  constructor() { super('Invalid or expired RGTools authorization.'); this.name = 'OpsAuthError' }
}
function invalid(): never { throw new OpsAuthError() }
function seconds(now: Date) {
  if (!Number.isFinite(now.getTime())) invalid()
  return Math.floor(now.getTime() / 1000)
}
function exact(record: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(record).some(key => !allowed.includes(key))) invalid()
}
function uuid(value: unknown): value is string { return typeof value === 'string' && UUID.test(value) }
function decode(part: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) invalid()
  const bytes = Buffer.from(part, 'base64url')
  if (bytes.toString('base64url') !== part) invalid()
  return bytes
}
function json(part: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(part)))
    if (!isRecord(value)) invalid()
    return value
  } catch { return invalid() }
}
function read(token: string, key: string | Buffer, maxBytes: number) {
  if (typeof token !== 'string' || token.length > maxBytes || Buffer.byteLength(token, 'utf8') > maxBytes) invalid()
  const parts = token.split('.')
  if (parts.length !== 3) invalid()
  const [headerPart, payloadPart, signaturePart] = parts
  const header = json(headerPart)
  exact(header, ['alg', 'typ'])
  if (header.alg !== 'HS256' || (header.typ !== undefined && header.typ !== 'JWT')) invalid()
  const signature = decode(signaturePart)
  const expected = createHmac('sha256', key).update(`${headerPart}.${payloadPart}`).digest()
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) invalid()
  return json(payloadPart)
}
type Purpose = 'session' | 'preview' | 'setup' | 'quote-link'
function key(config: OpsConfig, purpose: Purpose) {
  return createHmac('sha256', config.appSecret).update(`ops-dashboard.${purpose}.v1`).digest()
}
function sign(payload: Record<string, unknown>, config: OpsConfig, purpose: Purpose, maxBytes: number) {
  const body = [{ alg: 'HS256', typ: 'JWT' }, payload].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')
  const token = `${body}.${createHmac('sha256', key(config, purpose)).update(body).digest('base64url')}`
  if (Buffer.byteLength(token, 'utf8') > maxBytes) invalid()
  return token
}
function replayId(accountUuid: string, jti: string) {
  const bytes = createHash('sha256').update(`ops-dashboard.launch\0${accountUuid}\0${jti}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function verifyOpsLaunch(token: string, config: OpsConfig, now = new Date()): OpsLaunch {
  const payload = read(token, config.appSecret, 16384)
  exact(payload, ['eventVersion', 'eventName', 'auth', 'eventArgs', 'iat', 'jti', 'exp', 'nbf', 'iss', 'aud'])
  const at = seconds(now)
  if (typeof payload.eventName !== 'string') invalid()
  const eventName = payload.eventName.toLowerCase()
  if (payload.eventVersion !== '1.0' || (eventName !== 'ops_dashboard_menu' && eventName !== 'ops_loss_review' && eventName !== 'ops_get_quote_link') || !isRecord(payload.auth)) invalid()
  exact(payload.auth, ['accountUUID', 'staffUUID'])
  const { accountUUID, staffUUID } = payload.auth
  if (!uuid(accountUUID) || accountUUID.toLowerCase() !== config.accountUuid || !uuid(staffUUID)) invalid()
  if (!Number.isSafeInteger(payload.iat) || (payload.iat as number) > at + 30 || at - (payload.iat as number) > 300) invalid()
  if (typeof payload.jti !== 'string' || !payload.jti.trim() || payload.jti.length > 256) invalid()
  if (payload.exp !== undefined && (!Number.isSafeInteger(payload.exp) || (payload.exp as number) <= at - 30 || (payload.exp as number) <= (payload.iat as number) || (payload.exp as number) - (payload.iat as number) > 300)) invalid()
  if (payload.nbf !== undefined && (!Number.isSafeInteger(payload.nbf) || (payload.nbf as number) > at + 30)) invalid()
  if (payload.iss !== undefined && (typeof payload.iss !== 'string' || payload.iss.length > 1024)) invalid()
  if (payload.aud !== undefined && !(typeof payload.aud === 'string' || (Array.isArray(payload.aud) && payload.aud.length <= 16 && payload.aud.every(value => typeof value === 'string' && value.length <= 1024)))) invalid()
  const launch = { accountUuid: accountUUID.toLowerCase(), staffUuid: staffUUID.toLowerCase(), replayId: replayId(accountUUID.toLowerCase(), payload.jti), expiresAt: (payload.iat as number) + 300 }
  if (eventName !== 'ops_dashboard_menu') {
    if (!isRecord(payload.eventArgs)) invalid()
    exact(payload.eventArgs, ['jobUUID'])
    if (!uuid(payload.eventArgs.jobUUID)) invalid()
    return { ...launch, eventName, jobUuid: payload.eventArgs.jobUUID.toLowerCase() }
  } else if (!(Array.isArray(payload.eventArgs) && payload.eventArgs.length === 0) && !(isRecord(payload.eventArgs) && Object.keys(payload.eventArgs).length === 0)) invalid()
  return { ...launch, eventName }
}

function identity(value: unknown, config: OpsConfig): OpsIdentity {
  if (!isRecord(value) || !uuid(value.accountUuid) || value.accountUuid !== config.accountUuid || !uuid(value.staffUuid) || !uuid(value.userId)) invalid()
  return { accountUuid: value.accountUuid, staffUuid: value.staffUuid, userId: value.userId }
}
function lifetime(payload: Record<string, unknown>, at: number) {
  if (!Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) || (payload.iat as number) > at || (payload.exp as number) <= at || (payload.exp as number) <= (payload.iat as number) || (payload.exp as number) - (payload.iat as number) > SESSION_SECONDS) invalid()
}
function sessionIdentity(session: OpsSession, config: OpsConfig, at: number) {
  identity(session, config)
  if (!uuid(session.nonce) || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= at || session.expiresAt > at + SESSION_SECONDS) invalid()
}
export function issueOpsSession(actor: OpsIdentity, config: OpsConfig, now = new Date()): string {
  const at = seconds(now)
  return sign({ ...identity(actor, config), v: 1, purpose: 'session', nonce: randomUUID(), iat: at, exp: at + SESSION_SECONDS }, config, 'session', 4096)
}
export function verifyOpsSession(token: string, config: OpsConfig, now = new Date()): OpsSession {
  const payload = read(token, key(config, 'session'), 4096)
  exact(payload, ['v', 'purpose', 'accountUuid', 'staffUuid', 'userId', 'nonce', 'iat', 'exp'])
  lifetime(payload, seconds(now))
  if (payload.v !== 1 || payload.purpose !== 'session' || !uuid(payload.nonce)) invalid()
  return { ...identity(payload, config), nonce: payload.nonce, expiresAt: payload.exp as number }
}

export function issueOpsQuoteSession(session: OpsQuoteSession, config: OpsConfig, now = new Date()): string {
  const at = seconds(now)
  if (!uuid(session.jobUuid) || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= at || session.expiresAt > at + SESSION_SECONDS) invalid()
  return sign({ ...identity(session, config), v: 1, purpose: 'quote-link', iat: at, exp: session.expiresAt,
    jobUuid: session.jobUuid, intent: session.intent }, config, 'quote-link', 4096)
}

export function verifyOpsQuoteSession(token: string, config: OpsConfig, now = new Date()): OpsQuoteSession {
  const payload = read(token, key(config, 'quote-link'), 4096)
  exact(payload, ['v', 'purpose', 'accountUuid', 'staffUuid', 'userId', 'jobUuid', 'intent', 'iat', 'exp'])
  lifetime(payload, seconds(now))
  if (payload.v !== 1 || payload.purpose !== 'quote-link' || !uuid(payload.jobUuid)) invalid()
  const actor = identity(payload, config)
  const common = { ...actor, jobUuid: payload.jobUuid, expiresAt: payload.exp as number }
  if (payload.intent === null) return { ...common, intent: null }
  if (!isRecord(payload.intent)) invalid()
  if (payload.intent.kind === 'create') {
    exact(payload.intent, ['kind', 'generateQuotePdf', 'generateProposal'])
    const { generateProposal, generateQuotePdf } = payload.intent
    if ((generateQuotePdf !== undefined && generateQuotePdf !== true) ||
        (generateProposal !== undefined && generateProposal !== true) || (generateProposal && generateQuotePdf)) invalid()
    return { ...common, intent: { kind: 'create', ...(generateQuotePdf ? { generateQuotePdf: true } : {}),
      ...(generateProposal ? { generateProposal: true } : {}) } }
  }
  exact(payload.intent, ['kind', 'revision'])
  if (payload.intent.kind !== 'reactivate' || typeof payload.intent.revision !== 'string' || !payload.intent.revision.length || payload.intent.revision.length > 128) invalid()
  return { ...common, intent: { kind: 'reactivate', revision: payload.intent.revision } }
}
function decisionInput(value: unknown): SaveDecisionInput {
  if (!isRecord(value)) invalid()
  exact(value, ['jobUuid', 'expectedRevision', 'expectedSnapshotId', 'requestId', 'action', 'values', 'evidenceIds', 'explanation', 'acknowledgedEvidence'])
  if (!uuid(value.jobUuid) || !uuid(value.expectedSnapshotId) || !uuid(value.requestId) || !Number.isSafeInteger(value.expectedRevision) || (value.expectedRevision as number) < 0 || !['confirm', 'correct', 'keep_unknown'].includes(value.action as string) || typeof value.acknowledgedEvidence !== 'boolean' || typeof value.explanation !== 'string' || value.explanation.length > 8000) invalid()
  if (!Array.isArray(value.evidenceIds) || value.evidenceIds.length > 500 || value.evidenceIds.some(id => typeof id !== 'string' || id.length > 128) || new Set(value.evidenceIds).size !== value.evidenceIds.length || !isRecord(value.values)) invalid()
  exact(value.values, ['outcome', 'clientReason', 'internalReason', 'explanation', 'evidenceBasis', 'sourceAndDate', 'reviewerAndDate', 'nextCheck'])
  if (!OUTCOMES.includes(value.values.outcome as typeof OUTCOMES[number]) || !EVIDENCE_BASES.includes(value.values.evidenceBasis as typeof EVIDENCE_BASES[number])) invalid()
  for (const field of ['clientReason', 'internalReason', 'explanation', 'sourceAndDate', 'reviewerAndDate']) {
    if (typeof value.values[field] !== 'string' || (value.values[field] as string).length > 8000) invalid()
  }
  if (value.values.nextCheck !== null && !validEvidenceDate(value.values.nextCheck)) invalid()
  return value as unknown as SaveDecisionInput
}
export function issueOpsPreview(input: SaveDecisionInput, session: OpsSession, config: OpsConfig, now = new Date()): string {
  const at = seconds(now)
  sessionIdentity(session, config, at)
  return sign({ ...identity(session, config), v: 1, purpose: 'preview', sessionNonce: session.nonce, input: decisionInput(input), iat: at, exp: Math.min(at + SESSION_SECONDS, session.expiresAt) }, config, 'preview', MAX_PREVIEW_BYTES)
}
export function verifyOpsPreview(token: string, session: OpsSession, config: OpsConfig, now = new Date()): SaveDecisionInput {
  const at = seconds(now)
  sessionIdentity(session, config, at)
  const payload = read(token, key(config, 'preview'), MAX_PREVIEW_BYTES)
  exact(payload, ['v', 'purpose', 'accountUuid', 'staffUuid', 'userId', 'sessionNonce', 'input', 'iat', 'exp'])
  lifetime(payload, at)
  const actor = identity(payload, config)
  if (payload.v !== 1 || payload.purpose !== 'preview' || actor.staffUuid !== session.staffUuid || actor.userId !== session.userId || payload.sessionNonce !== session.nonce || (payload.exp as number) > session.expiresAt) invalid()
  return decisionInput(payload.input)
}

export function issueOpsSetup(userId: string, config: OpsConfig, now = new Date()): { state: string; nonce: string } {
  if (!uuid(userId)) invalid()
  const at = seconds(now)
  const nonce = randomUUID()
  const state = sign({ v: 1, purpose: 'setup', accountUuid: config.accountUuid, userId, nonce, iat: at, exp: at + SESSION_SECONDS }, config, 'setup', 4096)
  return { state, nonce }
}

export function verifyOpsSetup(state: string, nonce: string, config: OpsConfig, now = new Date()): { userId: string; replayId: string } {
  const payload = read(state, key(config, 'setup'), 4096)
  exact(payload, ['v', 'purpose', 'accountUuid', 'userId', 'nonce', 'iat', 'exp'])
  lifetime(payload, seconds(now))
  if (payload.v !== 1 || payload.purpose !== 'setup' || payload.accountUuid !== config.accountUuid || !uuid(payload.userId) || !uuid(nonce) || payload.nonce !== nonce) invalid()
  return { userId: payload.userId, replayId: replayId(config.accountUuid, `oauth-setup\0${nonce}`) }
}
