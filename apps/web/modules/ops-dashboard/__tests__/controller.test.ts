import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/db', () => ({ db: {} }))
import { createOpsHandlers, type OpsDependencies } from '../controller'
import { renderOpsScreen } from '../html'
import { reviewFixture, unknownValues } from '@/modules/loss-review/__tests__/ui-fixtures'
import { LossReviewError, type SaveDecisionInput } from '@/modules/loss-review/domain'
import type { OpsScreen } from '../contracts'
import type { OpsActor } from '../store'

const actor = { id: '41200000-0000-4000-8000-000000000001', name: 'Fictional reviewer', staffUuid: '41200000-0000-4000-8000-000000000002', role: 'admin' as const }
const accountUuid = '41200000-0000-4000-8000-000000000003'
const config = { enabled: true as const, appSecret: 'fictional-ops-secret-'.repeat(3), accountUuid, baseUrl: 'https://www.rgtools.co.nz' }
const session = { accountUuid, staffUuid: actor.staffUuid, userId: actor.id, nonce: '41200000-0000-4000-8000-000000000004', expiresAt: 1900000000 }
const row = reviewFixture()
const input: SaveDecisionInput = { jobUuid: row.jobUuid, expectedRevision: row.revision, expectedSnapshotId: row.snapshotId,
  requestId: '41200000-0000-4000-8000-000000000005', action: 'keep_unknown', values: { ...unknownValues, explanation: 'Insufficient evidence.' }, evidenceIds: [], explanation: 'Insufficient evidence.', acknowledgedEvidence: false }

function fixture(overrides: Partial<OpsDependencies> = {}) {
  const deps = {
    config: () => config, actor: vi.fn(async () => actor), consume: vi.fn(async () => true),
    verifyLaunch: vi.fn(() => ({ accountUuid, staffUuid: actor.staffUuid, replayId: actor.id, expiresAt: session.expiresAt })),
    issueSession: vi.fn(() => 'session-token'), verifySession: vi.fn(() => session),
    issuePreview: vi.fn(() => 'bound-preview'), verifyPreview: vi.fn(() => input),
    latestWorkOrders: vi.fn(async () => null), latestLosses: vi.fn(async () => null), losses: vi.fn(async () => [row]),
    workOrdersVersion: vi.fn(async () => 'work-version'), lossVersion: vi.fn(async () => 'loss-version'),
    history: vi.fn(async () => ({ events: [], hasNext: false })), changes: vi.fn(async () => null),
    refresh: vi.fn(async () => ({ ok: true as const, requestId: 'fictional-refresh' })),
    loss: vi.fn(async () => row), save: vi.fn(async () => ({ decision: { revision: 1 } })),
    render: vi.fn((screen: OpsScreen) => `<main>${screen.view}</main>`),
    now: () => new Date('2026-12-01T21:00:00.000Z'), ...overrides,
  }
  return { deps, handlers: createOpsHandlers(deps as Partial<OpsDependencies>) }
}
const launchRequest = (body = 'fictional-token') => new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', { method: 'POST', headers: { 'Content-Type': 'application/jwt' }, body })
const formRequest = (values: Record<string, string>) => new Request('https://www.rgtools.co.nz/api/ops-dashboard/view', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values) })

describe('native request diagnostics', () => {
  beforeEach(() => {
    vi.stubEnv('OPS_DASHBOARD_DIAGNOSTICS', 'false')
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

  it('stays quiet by default and preserves the request rejection', async () => {
    vi.stubEnv('OPS_DASHBOARD_DIAGNOSTICS', undefined)
    const { deps, handlers } = fixture()
    const response = await handlers.launch(new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'fictional-private-token',
    }))
    expect(response.status).toBe(400)
    expect(await response.text()).toBe('A signed ServiceM8 event is required.')
    expect(console.warn).not.toHaveBeenCalled()
    expect(deps.verifyLaunch).not.toHaveBeenCalled()
  })

  it.each([
    ['application/x-www-form-urlencoded; charset=utf-8', 'form-urlencoded'],
    ['application/fictional-private-header', 'other'],
  ])('reports only a fixed category for rejected content type %s', async (contentType, category) => {
    vi.stubEnv('OPS_DASHBOARD_DIAGNOSTICS', 'true')
    const { deps, handlers } = fixture()
    const response = await handlers.launch(new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', {
      method: 'POST', headers: { 'Content-Type': contentType, 'X-Private-Header': 'fictional-private-header' }, body: 'fictional-private-token',
    }))
    expect(response.status).toBe(400)
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[DEBUG-rg413-native]', { reason: 'content-type', requestType: category })
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('fictional-private')
    expect(deps.verifyLaunch).not.toHaveBeenCalled()
    expect(deps.actor).not.toHaveBeenCalled()
    expect(deps.issueSession).not.toHaveBeenCalled()
  })

  it.each([
    ['body-missing', undefined, {}],
    ['body-limit', 'fictional-private-token', { 'Content-Length': '16385' }],
    ['invalid-text', new Uint8Array([255, 254]), {}],
  ] as const)('distinguishes %s without reading private sources', async (reason, body, extraHeaders) => {
    vi.stubEnv('OPS_DASHBOARD_DIAGNOSTICS', 'true')
    const { deps, handlers } = fixture()
    const response = await handlers.launch(new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', {
      method: 'POST', headers: { 'Content-Type': 'application/jwt', ...extraHeaders }, body,
    }))
    expect(response.status).toBe(400)
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[DEBUG-rg413-native]', { reason, requestType: 'jwt' })
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('fictional-private')
    expect(deps.verifyLaunch).not.toHaveBeenCalled()
    expect(deps.actor).not.toHaveBeenCalled()
  })
})

describe('Ops Dashboard staff and domain boundary', () => {
  it('admits mapped staff to home and Work Orders without granting Loss Review access', async () => {
    const staff: OpsActor = { ...actor, role: 'staff' }
    const { deps, handlers } = fixture({ actor: async () => staff })
    expect((await handlers.launch(launchRequest())).status).toBe(200)
    expect(deps.render).toHaveBeenCalledWith({ view: 'home' }, expect.objectContaining({ canReviewLosses: false }))
    const response = await handlers.view(formRequest({ session: 'session-token', command: 'navigate', view: 'work-orders' }))
    expect(response.status).toBe(200)
    expect(deps.latestWorkOrders).toHaveBeenCalledOnce()
  })
  it('denies every Loss Review command for mapped staff before reading cases or verifying previews', async () => {
    const staff: OpsActor = { ...actor, role: 'staff' }
    const { deps, handlers } = fixture({ actor: async () => staff })
    const previewFields: Record<string, string> = {
      command: 'preview', jobUuid: input.jobUuid, expectedRevision: String(input.expectedRevision), expectedSnapshotId: input.expectedSnapshotId,
      requestId: input.requestId, action: input.action, decisionExplanation: input.explanation,
      ...Object.fromEntries(Object.entries(input.values).filter(([key]) => key !== 'reviewerAndDate').map(([key, value]) => [key, value ?? ''])),
    }
    const deniedCommands: Array<Record<string, string>> = [
      { command: 'navigate', view: 'loss-review' },
      { command: 'navigate', view: 'loss-detail', jobUuid: row.jobUuid },
      { command: 'version', view: 'loss-review' },
      { command: 'save', previewToken: 'bound-preview' },
      previewFields,
    ]
    for (const values of deniedCommands) expect((await handlers.view(formRequest({ session: 'session-token', ...values }))).status).toBe(403)
    expect(deps.losses).not.toHaveBeenCalled(); expect(deps.loss).not.toHaveBeenCalled()
    expect(deps.lossVersion).not.toHaveBeenCalled(); expect(deps.verifyPreview).not.toHaveBeenCalled()
    expect(deps.save).not.toHaveBeenCalled()
  })
  it('denies a direct loss Job launch for staff before consuming the launch or reading the case', async () => {
    const staff: OpsActor = { ...actor, role: 'staff' }
    const { deps, handlers } = fixture({ actor: async () => staff,
      verifyLaunch: () => ({ accountUuid, staffUuid: actor.staffUuid, replayId: actor.id, expiresAt: session.expiresAt, jobUuid: row.jobUuid }) })
    expect((await handlers.launch(launchRequest())).status).toBe(403)
    expect(deps.consume).not.toHaveBeenCalled(); expect(deps.loss).not.toHaveBeenCalled()
  })
  it('reads only accepted publication versions and dispatches only an explicit Work Orders update', async () => {
    const staff: OpsActor = { ...actor, role: 'staff' }
    const { deps, handlers } = fixture({ actor: async () => staff })
    const version = await handlers.view(formRequest({ session: 'session-token', command: 'version', view: 'work-orders' }))
    expect(version.status).toBe(200); expect(await version.json()).toEqual({ version: 'work-version' })
    expect(deps.refresh).not.toHaveBeenCalled(); expect(deps.latestWorkOrders).not.toHaveBeenCalled()
    const refresh = await handlers.view(formRequest({ session: 'session-token', command: 'refresh-work-orders' }))
    expect(refresh.status).toBe(200); expect(await refresh.json()).toEqual({ ok: true, requestId: 'fictional-refresh' })
    expect(deps.refresh).toHaveBeenCalledOnce()
  })
  it('rechecks removed staff links before version reads or update dispatch', async () => {
    const { deps, handlers } = fixture({ actor: async () => null })
    const commands: Array<Record<string, string>> = [{ command: 'version', view: 'work-orders' }, { command: 'refresh-work-orders' }]
    for (const values of commands) {
      expect((await handlers.view(formRequest({ session: 'session-token', ...values }))).status).toBe(403)
    }
    expect(deps.workOrdersVersion).not.toHaveBeenCalled(); expect(deps.refresh).not.toHaveBeenCalled()
  })
  it('loads publication history/change details using the authorised Work Orders view', async () => {
    const { deps, handlers } = fixture()
    const publication = '41200000-0000-4000-8000-000000000099'
    expect((await handlers.view(formRequest({ session: 'session-token', command: 'navigate', view: 'work-orders', historyPage: '2', publication, changePage: '3' }))).status).toBe(200)
    expect(deps.history).toHaveBeenCalledWith(2)
    expect(deps.changes).toHaveBeenCalledWith(publication)
  })
  it('retains bounded list context across preview-only saves without adding decision fields', async () => {
    const { deps, handlers } = fixture()
    const response = await handlers.view(formRequest({ session: 'session-token', command: 'save', previewToken: 'bound-preview',
      returnQ: 'fictional job', returnReviewState: 'Confirmed', returnOutcome: 'Lost', returnPage: '2', returnPageSize: '10' }))
    expect(response.status).toBe(200)
    expect(deps.save).toHaveBeenCalledWith(input, { id: actor.id, name: actor.name })
    expect(deps.render).toHaveBeenCalledWith(expect.objectContaining({ returnTo: {
      view: 'loss-review', q: 'fictional job', reviewState: 'Confirmed', outcome: 'Lost', page: 2, pageSize: 10,
    } }), expect.any(Object))
  })
  it('keeps disabled routes closed before reading private sources', async () => {
    const { deps, handlers } = fixture({ config: () => null })
    expect((await handlers.launch(launchRequest())).status).toBe(404)
    expect((await handlers.view(formRequest({}))).status).toBe(404)
    expect(deps.actor).not.toHaveBeenCalled(); expect(deps.losses).not.toHaveBeenCalled()
  })
  it('does not read or issue a session for an unmapped staff launch', async () => {
    const { deps, handlers } = fixture({ actor: async () => null })
    expect((await handlers.launch(launchRequest())).status).toBe(403)
    expect(deps.consume).not.toHaveBeenCalled(); expect(deps.issueSession).not.toHaveBeenCalled()
  })
  it('rejects a consumed launch before it issues a second session', async () => {
    const { deps, handlers } = fixture({ consume: async () => false })
    expect((await handlers.launch(launchRequest())).status).toBe(409)
    expect(deps.issueSession).not.toHaveBeenCalled()
  })
  it('opens the one shared home from a verified launch without a credentials-login redirect', async () => {
    const { deps, handlers } = fixture()
    const response = await handlers.launch(launchRequest())
    expect(response.status).toBe(200); expect(response.headers.get('location')).toBeNull()
    expect(await response.json()).toEqual({ eventResponse: '<main>home</main>' })
    expect(deps.issueSession).toHaveBeenCalledWith(expect.objectContaining({ userId: actor.id, staffUuid: actor.staffUuid }), config, expect.any(Date))
  })
  it('renders a real home using a nonce accepted by the renderer and matching the response CSP', async () => {
    const { handlers } = fixture({ render: renderOpsScreen })
    const response = await handlers.view(formRequest({ session: 'session-token', command: 'navigate', view: 'home' }))
    expect(response.status).toBe(200)
    const html = await response.text()
    const nonce = html.match(/<script nonce="([A-Za-z0-9_-]+)"/)?.[1]
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(response.headers.get('content-security-policy')).toContain(`script-src 'nonce-${nonce}'`)
  })
  it('rechecks the linked staff user on every navigation before source reads', async () => {
    const { deps, handlers } = fixture({ actor: async () => null })
    const response = await handlers.view(formRequest({ session: 'session-token', command: 'navigate', view: 'loss-review' }))
    expect(response.status).toBe(403); expect(deps.losses).not.toHaveBeenCalled()
  })
  it('loads the existing Work Orders reader through native POST navigation', async () => {
    const { deps, handlers } = fixture()
    const response = await handlers.view(formRequest({ session: 'session-token', command: 'navigate', view: 'work-orders' }))
    expect(response.status).toBe(200); expect(deps.latestWorkOrders).toHaveBeenCalledOnce()
    expect(response.headers.get('content-security-policy')).toContain('frame-ancestors https://*.servicem8.com')
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
  it('saves only a verified preview and derives reviewer identity server-side', async () => {
    const { deps, handlers } = fixture()
    const response = await handlers.view(formRequest({ session: 'session-token', command: 'save', previewToken: 'bound-preview' }))
    expect(response.status).toBe(200)
    expect(deps.verifyPreview).toHaveBeenCalledWith('bound-preview', session, config, expect.any(Date))
    expect(deps.save).toHaveBeenCalledWith(input, { id: actor.id, name: actor.name })
  })
  it('retains a stale review draft and does not report the rejected save as successful', async () => {
    const { deps, handlers } = fixture({ save: async () => { throw new LossReviewError('This review changed.', 'conflict') } })
    expect((await handlers.view(formRequest({ session: 'session-token', command: 'save', previewToken: 'bound-preview' }))).status).toBe(409)
    expect(deps.render).toHaveBeenCalledWith(expect.objectContaining({ view: 'loss-detail', draft: input, error: 'This review changed.' }), expect.any(Object))
  })
  it('rejects browser attempts to attach changed decision fields to a preview-only save', async () => {
    const { deps, handlers } = fixture()
    expect((await handlers.view(formRequest({ session: 'session-token', command: 'save', previewToken: 'bound-preview', clientReason: 'Forged' }))).status).toBe(403)
    expect(deps.save).not.toHaveBeenCalled()
  })
  it('enforces the actual streamed body cap when content-length is absent', async () => {
    const { deps, handlers } = fixture()
    const request = formRequest({ session: 'x'.repeat(2 * 1024 * 1024 + 1) })
    expect((await handlers.view(request)).status).toBe(400)
    expect(deps.verifySession).not.toHaveBeenCalled()
  })
})
