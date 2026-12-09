// @vitest-environment node
import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { getOpsConfig, type OpsConfig } from '../config'
import { issueOpsPreview, issueOpsQuoteSession, issueOpsSession, issueOpsSetup, verifyOpsLaunch, verifyOpsPreview, verifyOpsQuoteSession, verifyOpsSession, verifyOpsSetup } from '../auth'
import { emptyReviewValues, type SaveDecisionInput } from '@/modules/loss-review/domain'

const accountUuid = '11111111-1111-4111-8111-111111111111'
const staffUuid = '22222222-2222-4222-8222-222222222222'
const userId = '33333333-3333-4333-8333-333333333333'
const jobUuid = '44444444-4444-4444-8444-444444444444'
const config: OpsConfig = { enabled: true, appSecret: 'fictional-secret-only-for-unit-tests-123', accountUuid, baseUrl: 'https://www.rgtools.co.nz' }
const now = new Date('2026-12-02T01:00:00Z')
const seconds = Math.floor(now.getTime() / 1000)
const claims = () => ({ eventVersion: '1.0', eventName: 'ops_dashboard_menu', auth: { accountUUID: accountUuid, staffUUID: staffUuid }, eventArgs: {}, iat: seconds, jti: 'fictional-launch-1' })
function signed(payload: unknown, header: unknown = { alg: 'HS256', typ: 'JWT' }, secret = config.appSecret) {
  const body = [header, payload].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`
}
const identity = { accountUuid, staffUuid, userId }
const input: SaveDecisionInput = { jobUuid, expectedRevision: 0, expectedSnapshotId: jobUuid, requestId: userId, action: 'keep_unknown', values: { ...emptyReviewValues(), explanation: 'No attributable evidence.' }, evidenceIds: [], explanation: 'Reason remains unknown.', acknowledgedEvidence: false }

describe('native launch authorization', () => {
  it('accepts the native iat+jti launch without exp and scopes the staff identity', () => {
    expect(verifyOpsLaunch(signed(claims()), config, now)).toMatchObject({ accountUuid, staffUuid })
  })
  it('accepts a signed mixed-case menu event', () => {
    expect(verifyOpsLaunch(signed({ ...claims(), eventName: 'Ops_Dashboard_Menu' }), config, now)).toMatchObject({ accountUuid, staffUuid })
  })
  it('accepts a signed mixed-case Job action and retains its required UUID', () => {
    expect(verifyOpsLaunch(signed({ ...claims(), eventName: 'Ops_Loss_Review', eventArgs: { jobUUID: jobUuid } }), config, now).jobUuid).toBe(jobUuid)
    expect(() => verifyOpsLaunch(signed({ ...claims(), eventName: 'Ops_Loss_Review', eventArgs: {} }), config, now)).toThrow()
  })
  it('supports empty menu arrays and requires the Job action UUID', () => {
    expect(verifyOpsLaunch(signed({ ...claims(), eventArgs: [] }), config, now).jobUuid).toBeUndefined()
    expect(verifyOpsLaunch(signed({ ...claims(), eventName: 'ops_loss_review', eventArgs: { jobUUID: jobUuid } }), config, now).jobUuid).toBe(jobUuid)
    for (const eventArgs of [{}, { jobUUID: 'not-a-uuid' }, { jobUUID: jobUuid, extra: true }]) {
      expect(() => verifyOpsLaunch(signed({ ...claims(), eventName: 'ops_loss_review', eventArgs }), config, now)).toThrow()
    }
  })
  it.each([
    { iat: seconds - 301 }, { iat: seconds + 31 }, { iat: undefined }, { jti: undefined }, { jti: '' },
    { exp: seconds - 31 }, { exp: seconds + 301 }, { nbf: seconds + 31 },
    { eventVersion: '2.0' }, { eventName: 'rg_draft_reply' }, { eventArgs: { jobUUID: jobUuid } },
    { auth: { accountUUID: jobUuid, staffUUID: staffUuid } }, { auth: { accountUUID: accountUuid, staffUUID: 'bad' } },
  ])('rejects unsafe launch claims %j', patch => {
    expect(() => verifyOpsLaunch(signed({ ...claims(), ...patch }), config, now)).toThrow()
  })
  it('rejects algorithm confusion, wrong signatures, tampering and malformed compact tokens', () => {
    const good = signed(claims())
    for (const token of [signed(claims(), { alg: 'none' }), signed(claims(), { alg: 'HS512' }), signed(claims(), { alg: 'HS256', crit: ['x'] }), signed(claims(), undefined, 'wrong-secret'), `${good} `, good.replace('eyJ', 'eyK'), `${good}.extra`, 'a.b.c', 'x'.repeat(16385)]) {
      expect(() => verifyOpsLaunch(token, config, now)).toThrow()
    }
  })
  it('uses account+jti replay identity across serialization and events', () => {
    const first = verifyOpsLaunch(signed(claims()), config, now).replayId
    const { jti, ...rest } = claims()
    expect(verifyOpsLaunch(signed({ jti, ...rest }), config, now).replayId).toBe(first)
    expect(verifyOpsLaunch(signed({ ...claims(), eventName: 'ops_loss_review', eventArgs: { jobUUID: jobUuid } }), config, now).replayId).toBe(first)
    expect(verifyOpsLaunch(signed({ ...claims(), jti: 'different' }), config, now).replayId).not.toBe(first)
    expect(verifyOpsLaunch(signed({ ...claims(), auth: { accountUUID: jobUuid, staffUUID: staffUuid } }), { ...config, accountUuid: jobUuid }, now).replayId).not.toBe(first)
  })
})

describe('purpose-separated capabilities', () => {
  it('binds the current job, actor and reactivation command to a short-lived quote-only session', () => {
    const quote = { ...identity, jobUuid, expiresAt: seconds + 600, intent: { kind: 'reactivate' as const, revision: 'fictional-revision' } }
    const token = issueOpsQuoteSession(quote, config, now)
    expect(verifyOpsQuoteSession(token, config, now)).toEqual(quote)
    expect(() => verifyOpsQuoteSession(token, config, new Date(now.getTime() + 600000))).toThrow()
    expect(() => verifyOpsSession(token, config, now)).toThrow()
    expect(() => verifyOpsQuoteSession(issueOpsSession(identity, config, now), config, now)).toThrow()
  })
  it('issues a ten-minute session and rejects expiry, account mismatch and altered signatures', () => {
    const token = issueOpsSession(identity, config, now)
    expect(verifyOpsSession(token, config, now)).toMatchObject({ ...identity, expiresAt: seconds + 600 })
    expect(() => verifyOpsSession(token, config, new Date(now.getTime() + 600000))).toThrow()
    expect(() => verifyOpsSession(token, { ...config, accountUuid: jobUuid }, now)).toThrow()
    expect(() => verifyOpsSession(`${token.slice(0, -1)}!`, config, now)).toThrow()
    expect(() => verifyOpsSession(signed(claims()), config, now)).toThrow()
  })
  it('binds the exact preview input to the reviewer and individual session', () => {
    const session = verifyOpsSession(issueOpsSession(identity, config, now), config, now)
    const token = issueOpsPreview(input, session, config, now)
    expect(verifyOpsPreview(token, session, config, now)).toEqual(input)
    const other = verifyOpsSession(issueOpsSession(identity, config, now), config, now)
    expect(() => verifyOpsPreview(token, other, config, now)).toThrow()
    expect(() => verifyOpsPreview(token, { ...session, userId: jobUuid }, config, now)).toThrow()
    expect(() => verifyOpsPreview(token, { ...session, staffUuid: jobUuid }, config, now)).toThrow()
    expect(() => verifyOpsSession(token, config, now)).toThrow()
    expect(() => verifyOpsPreview(token, session, config, new Date(now.getTime() + 600000))).toThrow()
  })
  it('preserves large valid domain input and caps preview at the session expiry', () => {
    const session = verifyOpsSession(issueOpsSession(identity, config, now), config, now)
    const later = new Date(now.getTime() + 590000)
    const large = { ...input, evidenceIds: Array.from({ length: 500 }, (_, n) => `${n}-${'界'.repeat(120)}`), values: { ...input.values, explanation: '界'.repeat(8000) } }
    const token = issueOpsPreview(large, session, config, later)
    expect(token.length).toBeGreaterThan(65536)
    expect(verifyOpsPreview(token, session, config, later)).toEqual(large)
    expect(() => verifyOpsPreview(token, session, config, new Date(now.getTime() + 600000))).toThrow()
  })
})

describe('default-off and origin configuration', () => {
  const env = { OPS_DASHBOARD_ENABLED: 'true', OPS_DASHBOARD_APP_SECRET: config.appSecret, OPS_DASHBOARD_ACCOUNT_UUID: accountUuid, OPS_DASHBOARD_BASE_URL: config.baseUrl }
  it('defaults off and accepts only explicitly enabled complete configuration', () => {
    expect(getOpsConfig({})).toBeNull()
    expect(getOpsConfig({ OPS_DASHBOARD_ENABLED: 'false' })).toBeNull()
    expect(getOpsConfig(env)).toEqual(config)
    expect(() => getOpsConfig({ OPS_DASHBOARD_ENABLED: 'true' })).toThrow()
  })
  it.each(['http://www.rgtools.co.nz', 'https://evil.test', 'https://www.rgtools.co.nz/path', 'https://www.rgtools.co.nz?x=1', 'https://user:pass@www.rgtools.co.nz', 'http://localhost:3000'])('rejects unapproved base URL %s', baseUrl => {
    expect(() => getOpsConfig({ ...env, OPS_DASHBOARD_BASE_URL: baseUrl })).toThrow()
  })
  it('permits owned HTTP fixtures only in test and the exact stable dev HTTPS origin', () => {
    expect(getOpsConfig({ ...env, NODE_ENV: 'test', OPS_DASHBOARD_BASE_URL: 'http://127.0.0.1:3456' })?.baseUrl).toBe('http://127.0.0.1:3456')
    expect(getOpsConfig({ ...env, OPS_DASHBOARD_BASE_URL: 'https://rgtools-git-dev-royalglass-debugs-projects.vercel.app' })).not.toBeNull()
  })
})

describe('one-time administrator OAuth setup state', () => {
  it('binds the current administrator and configured account to the cookie nonce', () => {
    const { state, nonce } = issueOpsSetup(userId, config, now)
    const verified = verifyOpsSetup(state, nonce, config, now)
    expect(verified.userId).toBe(userId)
    expect(verifyOpsSetup(state, nonce, config, now).replayId).toBe(verified.replayId)
    expect(() => verifyOpsSetup(state, jobUuid, config, now)).toThrow()
    expect(() => verifyOpsSetup(state, nonce, { ...config, accountUuid: jobUuid }, now)).toThrow()
    expect(() => verifyOpsSetup(state, nonce, config, new Date(now.getTime() + 600000))).toThrow()
  })
  it('separates setup from sessions and fresh setups from previous replay identities', () => {
    const first = issueOpsSetup(userId, config, now)
    const second = issueOpsSetup(userId, config, now)
    expect(verifyOpsSetup(first.state, first.nonce, config, now).replayId).not.toBe(verifyOpsSetup(second.state, second.nonce, config, now).replayId)
    expect(() => verifyOpsSetup(issueOpsSession(identity, config, now), first.nonce, config, now)).toThrow()
    expect(() => verifyOpsSession(first.state, config, now)).toThrow()
    expect(() => issueOpsSetup('invalid-user', config, now)).toThrow()
  })
  it('reads the separate optional app identifier without requiring it for existing config fixtures', () => {
    expect(getOpsConfig({ OPS_DASHBOARD_ENABLED: 'true', OPS_DASHBOARD_APP_SECRET: config.appSecret, OPS_DASHBOARD_ACCOUNT_UUID: accountUuid, OPS_DASHBOARD_BASE_URL: config.baseUrl, OPS_DASHBOARD_APP_ID: 'fictional-ops-app' })?.appId).toBe('fictional-ops-app')
  })
})
