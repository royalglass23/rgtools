import { describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/db', () => ({ db: {} }))
import { createOpsHandlers, type OpsDependencies } from '../controller'
import { reviewFixture, unknownValues } from '@/modules/loss-review/__tests__/ui-fixtures'
import { LossReviewError, type SaveDecisionInput } from '@/modules/loss-review/domain'
import type { OpsScreen } from '../contracts'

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
    loss: vi.fn(async () => row), save: vi.fn(async () => ({ decision: { revision: 1 } })),
    render: vi.fn((screen: OpsScreen) => `<main>${screen.view}</main>`),
    now: () => new Date('2026-12-01T21:00:00.000Z'), ...overrides,
  }
  return { deps, handlers: createOpsHandlers(deps as Partial<OpsDependencies>) }
}
const launchRequest = (body = 'fictional-token') => new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', { method: 'POST', headers: { 'Content-Type': 'application/jwt' }, body })
const formRequest = (values: Record<string, string>) => new Request('https://www.rgtools.co.nz/api/ops-dashboard/view', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values) })

describe('Ops Dashboard staff and domain boundary', () => {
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
