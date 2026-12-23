import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/db', () => ({ db: {} }))
import { createOpsHandlers, type OpsDependencies } from '../controller'
import { issueOpsSession, verifyOpsLaunch, verifyOpsSession } from '../auth'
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
    staffName: vi.fn(async () => actor.name),
    canTrackQuotes: vi.fn(async () => false),
    quoteOverview: vi.fn().mockResolvedValue({ marker: 'fictional-overview' }),
    quoteList: vi.fn().mockResolvedValue({ marker: 'fictional-list' }),
    quoteDetail: vi.fn().mockResolvedValue({ marker: 'fictional-detail' }),
    verifyLaunch: vi.fn(() => ({ eventName: 'ops_dashboard_menu' as const, accountUuid, staffUuid: actor.staffUuid, replayId: actor.id, expiresAt: session.expiresAt })),
    issueSession: vi.fn(() => 'session-token'), verifySession: vi.fn(() => session),
    issuePreview: vi.fn(() => 'bound-preview'), verifyPreview: vi.fn(() => input),
    latestWorkOrders: vi.fn(async () => null), latestLosses: vi.fn(async () => null), losses: vi.fn(async () => [row]),
    workOrdersVersion: vi.fn(async () => 'work-version'), lossVersion: vi.fn(async () => 'loss-version'),
    history: vi.fn(async () => ({ events: [], hasNext: false })), changes: vi.fn(async () => null),
    refresh: vi.fn(async () => ({ ok: true as const, requestId: 'fictional-refresh' })),
    recordWorkflow: vi.fn<OpsDependencies['recordWorkflow']>(async () => undefined),
    loss: vi.fn(async () => row), save: vi.fn(async () => ({ decision: { revision: 1 } })),
    render: vi.fn((screen: OpsScreen) => `<main>${screen.view}</main>`),
    now: () => new Date('2026-12-01T21:00:00.000Z'), ...overrides,
  }
  return { deps, handlers: createOpsHandlers(deps as Partial<OpsDependencies>) }
}
const launchRequest = (body = 'fictional-token') => new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', { method: 'POST', headers: { 'Content-Type': 'application/jwt' }, body })
const formRequest = (values: Record<string, string>) => new Request('https://www.rgtools.co.nz/api/ops-dashboard/view', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values) })

describe('current Quote Tracker access on native reads', () => {
  it.each(['admin', 'staff'] as const)('denies every quote view for a currently denied %s before reading data', async role => {
    const { deps, handlers } = fixture({ actor: async () => ({ ...actor, role }) })
    for (const view of ['quote-tracker', 'quote-list', 'quote-detail']) {
      const response = await handlers.view(formRequest({ session: 'session-token', command: 'navigate', view, ...(view === 'quote-detail' ? { quoteId: actor.id } : {}) }))
      expect(response.status).toBe(403)
    }
    expect(deps.quoteOverview).not.toHaveBeenCalled()
    expect(deps.quoteList).not.toHaveBeenCalled()
    expect(deps.quoteDetail).not.toHaveBeenCalled()
    expect(deps.recordWorkflow).not.toHaveBeenCalled()
  })
  it.each(['admin', 'staff'] as const)('uses current module permission for %s and rechecks after revocation', async role => {
    const canTrackQuotes = vi.fn().mockResolvedValue(true)
    const { deps, handlers } = fixture({ actor: async () => ({ ...actor, role }), canTrackQuotes })
    const home = await handlers.launch(launchRequest())
    expect(home.status).toBe(200)
    expect(deps.render).toHaveBeenLastCalledWith({ view: 'home' }, expect.objectContaining({ canTrackQuotes: true }))
    for (const view of ['quote-tracker', 'quote-list', 'quote-detail']) {
      const response = await handlers.view(formRequest({ session: 'session-token', command: 'navigate', view, ...(view === 'quote-detail' ? { quoteId: actor.id } : {}) }))
      expect(response.status).toBe(200)
    }
    expect(canTrackQuotes).toHaveBeenCalledWith(actor.id)
    expect(deps.quoteOverview).toHaveBeenCalledOnce()
    expect(deps.quoteList).toHaveBeenCalledOnce()
    expect(deps.quoteDetail).toHaveBeenCalledExactlyOnceWith(actor.id)
    canTrackQuotes.mockResolvedValue(false)
    for (const view of ['quote-tracker', 'quote-list', 'quote-detail']) {
      expect((await handlers.view(formRequest({ session: 'session-token', command: 'navigate', view, ...(view === 'quote-detail' ? { quoteId: actor.id } : {}) }))).status).toBe(403)
    }
    expect(deps.quoteOverview).toHaveBeenCalledOnce()
    expect(deps.quoteList).toHaveBeenCalledOnce()
    expect(deps.quoteDetail).toHaveBeenCalledOnce()
  })
  it('retains hidden home destination and mapped actor binding when access changes', async () => {
    const { deps, handlers } = fixture()
    expect((await handlers.launch(launchRequest())).status).toBe(200)
    expect(deps.render).toHaveBeenLastCalledWith({ view: 'home' }, expect.objectContaining({ canTrackQuotes: false }))
    const changed = fixture({ actor: async () => ({ ...actor, id: row.jobUuid }), canTrackQuotes: async () => true })
    expect((await changed.handlers.view(formRequest({ session: 'session-token', command: 'navigate', view: 'quote-tracker' }))).status).toBe(403)
    expect(changed.deps.quoteOverview).not.toHaveBeenCalled()
  })
  it('reports data and render faults on the embedded overview, then records recovery', async () => {
    const quoteOverview = vi.fn().mockRejectedValueOnce(new Error('private datasource details')).mockResolvedValue({ marker: 'fictional-overview' })
    const render = vi.fn<OpsDependencies['render']>((screen) => `<main>${screen.view}</main>`)
    const recordWorkflow = vi.fn<OpsDependencies['recordWorkflow']>(async () => undefined)
    const { handlers } = fixture({ canTrackQuotes: async () => true, quoteOverview, render, recordWorkflow })
    const overviewRequest = () => formRequest({ session: 'session-token', command: 'navigate', view: 'quote-tracker' })
    const failure = await handlers.view(overviewRequest())
    expect(failure.status).toBe(503)
    expect(await failure.text()).not.toContain('private')
    render.mockImplementationOnce(() => { throw new Error('private render details') })
    expect((await handlers.view(overviewRequest())).status).toBe(503)
    expect((await handlers.view(overviewRequest())).status).toBe(200)

    expect(recordWorkflow.mock.calls).toEqual([
      [{ workflow: 'quote-tracker-servicem8', stage: 'overview-data', outcome: 'failed', runId: expect.any(String) }],
      [{ workflow: 'quote-tracker-servicem8', stage: 'overview-render', outcome: 'failed', runId: expect.any(String) }],
      [{ workflow: 'quote-tracker-servicem8', stage: 'overview-render', outcome: 'succeeded', runId: expect.any(String) }],
    ])
    expect(new Set(recordWorkflow.mock.calls.map(([event]) => event.runId)).size).toBe(3)
  })
  it('keeps a missing detail from reporting an outage or a recovery', async () => {
    const { deps, handlers } = fixture({ canTrackQuotes: async () => true, quoteDetail: async () => null })
    const response = await handlers.view(formRequest({ session: 'session-token', command: 'navigate', view: 'quote-detail', quoteId: actor.id }))
    expect(await response.text()).toBe('<main>error</main>')
    expect(deps.recordWorkflow).not.toHaveBeenCalled()
  })
})

function signedNativeEvent(patch: Record<string, unknown> = {}, secret = config.appSecret): string {
  const payload = { eventVersion: '1.0', eventName: 'ops_dashboard_menu', auth: { accountUUID: accountUuid, staffUUID: actor.staffUuid },
    eventArgs: {}, iat: Math.floor(new Date('2026-12-01T21:00:00.000Z').getTime() / 1000), jti: 'fictional-native-launch', ...patch }
  const body = [{ alg: 'HS256', typ: 'JWT' }, payload].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.')
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`
}

describe('Get quote link on a signed ServiceM8 job', () => {
  const token = (eventArgs: unknown = { jobUUID: row.jobUuid }) => signedNativeEvent({ eventName: 'OpS_GeT_QuOtE_LiNk', eventArgs })
  const link = 'https://quotes.royalglass.co.nz/q/fictional'
  const expiresAt = new Date('2027-01-01T00:00:00Z')
  function setup(overrides: Partial<OpsDependencies> = {}) {
    const quoteLinkState = vi.fn<OpsDependencies['quoteLinkState']>().mockResolvedValue({ kind: 'missing' })
    const createQuoteLink = vi.fn<OpsDependencies['createQuoteLink']>().mockResolvedValue({ ok: false, reason: 'no_quote_pdf', message: 'Generate the quote in ServiceM8 first.' })
    const canTrackQuotes = vi.fn<OpsDependencies['canTrackQuotes']>().mockResolvedValue(true)
    const { handlers, deps } = fixture({ config: () => ({ ...config, quoteLinkEnabled: true }), verifyLaunch: verifyOpsLaunch,
      render: renderOpsScreen, quoteLinkState, createQuoteLink, canTrackQuotes,
      expirySettings: async () => ({ defaultPreset: '30d' }), ...overrides })
    return { handlers, deps, quoteLinkState, createQuoteLink, canTrackQuotes }
  }
  function modalForm(html: string, command: string) {
    const form = Array.from(new DOMParser().parseFromString(html, 'text/html').forms).find(el => new FormData(el).get('command') === command)
    expect(form).toBeTruthy()
    return Object.fromEntries(new FormData(form!).entries()) as Record<string, string>
  }
  async function launchModal(handlers: ReturnType<typeof createOpsHandlers>, jobUuid = row.jobUuid) {
    const response = await handlers.launch(launchRequest(token({ jobUUID: jobUuid })))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    return (await response.json()).eventResponse as string
  }

  it('opens read-only, bootstraps read-only from the ServiceM8 origin, then creates with the configured expiry and mapped actor', async () => {
    const { handlers, quoteLinkState, createQuoteLink } = setup()
    const html = await launchModal(handlers)
    expect(html).toContain('Create tracked link')
    expect(html).not.toContain('Generate quote and create link')
    expect(createQuoteLink).not.toHaveBeenCalled()
    expect(quoteLinkState).toHaveBeenCalledExactlyOnceWith(row.jobUuid)
    const bootstrap = await handlers.view(formRequest(modalForm(html, 'show-quote-link')))
    expect(bootstrap.status).toBe(200)
    expect(createQuoteLink).not.toHaveBeenCalled()
    const pending = modalForm(await bootstrap.text(), 'create-quote-link')
    expect(Object.keys(pending).sort()).toEqual(['command', 'session'])
    createQuoteLink.mockResolvedValueOnce({ ok: true, quoteId: actor.id, link, expiresAt, shortCode: 'fictional',
      clientName: 'Fictional', jobAddress: null, quoteValue: '250.00', storageDriver: 'local' })
    const response = await handlers.view(formRequest(pending))
    expect(response.status).toBe(200)
    const completed = await response.text()
    expect(completed).toContain(link)
    expect(completed).toContain('Copy link')
    expect(createQuoteLink).toHaveBeenCalledExactlyOnceWith({ jobUuid: row.jobUuid, ownerUserId: actor.id, expiry: '30d', nativeIntent: { kind: 'create' } })
    quoteLinkState.mockResolvedValue({ kind: 'live', link, expiresAt })
    expect(await (await handlers.view(formRequest(pending))).text()).toContain(link)
    expect(createQuoteLink).toHaveBeenCalledOnce()
  })

  it('offers generation only on the approved signed job and checks eligibility again on submit', async () => {
    const otherJobUuid = '41200000-0000-4000-8000-000000000009'
    let quoteGenerationJobUuid: string | undefined
    const { handlers, createQuoteLink } = setup({
      config: () => ({ ...config, quoteLinkEnabled: true, quoteGenerationJobUuid }),
    })
    const ordinary = await launchModal(handlers)
    quoteGenerationJobUuid = row.jobUuid
    const approved = await launchModal(handlers)
    const other = await launchModal(handlers, otherJobUuid)
    expect(approved).toContain('Generate quote and create link')
    expect(other).toContain('Create tracked link')
    expect(other).not.toContain('Generate quote and create link')
    expect(createQuoteLink).not.toHaveBeenCalled()

    const approvedForm = modalForm(approved, 'create-quote-link')
    expect(ordinary).toContain('Create tracked link')
    await handlers.view(formRequest(modalForm(ordinary, 'create-quote-link')))
    expect(createQuoteLink.mock.lastCall?.[0]).toMatchObject({ jobUuid: row.jobUuid })
    expect(createQuoteLink.mock.lastCall?.[0]).not.toHaveProperty('generateQuotePdf')
    await handlers.view(formRequest(modalForm(other, 'create-quote-link')))
    expect(createQuoteLink.mock.lastCall?.[0]).toMatchObject({ jobUuid: otherJobUuid })
    expect(createQuoteLink.mock.lastCall?.[0]).not.toHaveProperty('generateQuotePdf')
    await handlers.view(formRequest(approvedForm))
    expect(createQuoteLink.mock.lastCall?.[0]).toMatchObject({ jobUuid: row.jobUuid, generateQuotePdf: true })
    quoteGenerationJobUuid = undefined
    await handlers.view(formRequest(approvedForm))
    expect(createQuoteLink.mock.lastCall?.[0]).toMatchObject({ jobUuid: row.jobUuid })
    expect(createQuoteLink.mock.lastCall?.[0]).not.toHaveProperty('generateQuotePdf')
  })

  it('uses the existing signed submit route for a distinct internal proposal intent', async () => {
    const { handlers, createQuoteLink } = setup({
      config: () => ({ ...config, quoteLinkEnabled: true, quoteGenerationJobUuid: row.jobUuid }),
    })
    vi.stubEnv('RGTOOLS_PROPOSAL_PILOT_JOB_UUID', row.jobUuid)
    try {
      const html = await launchModal(handlers)
      expect(html).toContain('Create the protected R260208 proposal review link')
      expect(createQuoteLink).not.toHaveBeenCalled()
      createQuoteLink.mockResolvedValueOnce({ ok: true, quoteId: actor.id, link, expiresAt, shortCode: 'fictional',
        clientName: 'Royal Glass internal proposal', jobAddress: null, quoteValue: '11226.30', storageDriver: 'local' })
      const response = await handlers.view(formRequest(modalForm(html, 'create-quote-link')))
      expect(response.status).toBe(200)
      expect(await response.text()).toContain(link)
      expect(createQuoteLink).toHaveBeenCalledExactlyOnceWith({
        jobUuid: row.jobUuid, ownerUserId: actor.id, expiry: '30d', nativeIntent: { kind: 'create', generateProposal: true },
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('renders actionable missing-PDF and retry screens without leaking source errors', async () => {
    const { handlers, quoteLinkState, createQuoteLink } = setup()
    const submit = modalForm(await launchModal(handlers), 'create-quote-link')
    quoteLinkState.mockRejectedValueOnce(new Error('private state read failure'))
    const unavailable = await handlers.view(formRequest(submit))
    expect(unavailable.status).toBe(503)
    expect(await unavailable.text()).not.toContain('private')
    expect(createQuoteLink).not.toHaveBeenCalled()
    const missing = await handlers.view(formRequest(submit))
    expect(missing.status).toBe(400)
    expect(await missing.text()).toContain('Generate the quote in ServiceM8 first.')
    createQuoteLink.mockRejectedValueOnce(new Error('private backend information'))
    const failure = await handlers.view(formRequest(submit))
    expect(failure.status).toBe(503)
    const body = await failure.text()
    expect(body).toContain('Could not create the tracked link. Try again.')
    expect(body).not.toContain('private backend')
    expect(modalForm(body, 'create-quote-link').session).toBeTruthy()
  })

  it('shows a live link without a creation form and requires explicit confirmation for reactivation', async () => {
    const { handlers, quoteLinkState, createQuoteLink } = setup()
    quoteLinkState.mockResolvedValueOnce({ kind: 'live', link, expiresAt: null })
    const live = await launchModal(handlers)
    expect(live).toContain('This link has no expiry date.')
    expect(live).toContain(link)
    expect(live).not.toContain('value="create-quote-link"')
    quoteLinkState.mockResolvedValue({ kind: 'reactivation', revision: 'current-revision' })
    const inactive = await launchModal(handlers)
    expect(inactive).toContain('previously shared copies')
    const reactivate = modalForm(inactive, 'reactivate-quote-link')
    expect((await handlers.view(formRequest({ ...reactivate, command: 'create-quote-link' }))).status).toBe(403)
    expect(createQuoteLink).not.toHaveBeenCalled()
    createQuoteLink.mockResolvedValueOnce({ ok: false, reason: 'confirmation_required', message: 'Changed' })
    const conflict = await handlers.view(formRequest(reactivate))
    expect(conflict.status).toBe(409)
    expect(await conflict.text()).toContain('Review its current state')
    expect(createQuoteLink).toHaveBeenCalledWith(expect.objectContaining({ jobUuid: row.jobUuid, nativeIntent: { kind: 'reactivate', revision: 'current-revision' } }))
  })

  it('denies revoked staff, unrelated signed sessions, swapped job data, missing job claim and replay', async () => {
    const { handlers, canTrackQuotes, createQuoteLink, quoteLinkState } = setup()
    const submit = modalForm(await launchModal(handlers), 'create-quote-link')
    expect((await handlers.view(formRequest({ ...submit, jobUuid: actor.id }))).status).toBe(403)
    expect((await handlers.view(formRequest({ ...submit, session: issueOpsSession(session, config, new Date('2026-12-01T21:00:00Z')) }))).status).toBe(403)
    const tampered = submit.session.replace(/\.[^.]+$/, '.invalid')
    expect((await handlers.view(formRequest({ ...submit, session: tampered }))).status).toBe(403)
    expect((await handlers.launch(launchRequest(token({})))).status).toBe(403)
    canTrackQuotes.mockResolvedValue(false)
    expect((await handlers.view(formRequest(submit))).status).toBe(403)
    expect(await launchModal(handlers)).toContain('does not have RGTools Quote Tracker access')
    expect(createQuoteLink).not.toHaveBeenCalled()
    expect(quoteLinkState).toHaveBeenCalledOnce()
    const replay = setup({ consume: async () => false })
    expect(await launchModal(replay.handlers)).toContain('Open Get quote link again')
    expect(replay.quoteLinkState).not.toHaveBeenCalled()
  })

  it('can disable only the new action even if a signed launch or form is still active', async () => {
    let quoteLinkEnabled = true
    const { handlers, createQuoteLink } = setup({ config: () => ({ ...config, quoteLinkEnabled }) })
    const submit = modalForm(await launchModal(handlers), 'create-quote-link')
    quoteLinkEnabled = false
    expect((await handlers.view(formRequest(submit))).status).toBe(403)
    expect(await launchModal(handlers)).toContain('currently unavailable')
    expect((await handlers.launch(launchRequest(signedNativeEvent()))).status).toBe(200)
    expect(createQuoteLink).not.toHaveBeenCalled()
  })
})

describe('native callback transport', () => {
  it('reports a verified native Home launch failure and recovery independently of quote views', async () => {
    const consume = vi.fn().mockRejectedValueOnce(new Error('private session store failure'))
      .mockRejectedValueOnce(new Error('unrelated staff session failure')).mockResolvedValue(true)
    const recordWorkflow = vi.fn<OpsDependencies['recordWorkflow']>(async () => undefined)
    const canTrackQuotes = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const createQuoteLink = vi.fn()
    const { deps, handlers } = fixture({ verifyLaunch: verifyOpsLaunch, consume, recordWorkflow, canTrackQuotes, createQuoteLink, render: renderOpsScreen })
    const failure = await handlers.launch(launchRequest(signedNativeEvent()))
    expect(failure.status).toBe(503)
    expect(await failure.text()).not.toContain('private')
    expect((await handlers.launch(launchRequest(signedNativeEvent({}, 'invalid')))).status).toBe(403)
    const unrelatedFailure = await handlers.launch(launchRequest(signedNativeEvent({ jti: 'fictional-no-quote-access-failure' })))
    expect(unrelatedFailure.status).toBe(503)
    expect(recordWorkflow).toHaveBeenCalledTimes(1)

    const unrelatedHome = await handlers.launch(launchRequest(signedNativeEvent({ jti: 'fictional-no-quote-access' })))
    expect(unrelatedHome.status).toBe(200)
    expect((await unrelatedHome.json()).eventResponse).not.toContain('value="quote-tracker"')
    expect(recordWorkflow).toHaveBeenCalledTimes(1)

    const recovery = await handlers.launch(launchRequest(signedNativeEvent({ jti: 'fictional-recovery' })))
    expect(recovery.status).toBe(200)
    expect((await recovery.json()).eventResponse).toContain('value="quote-tracker"')
    expect(deps.createQuoteLink).not.toHaveBeenCalled()
    expect(deps.save).not.toHaveBeenCalled()
    expect(deps.refresh).not.toHaveBeenCalled()
    expect(recordWorkflow.mock.calls).toEqual([
      [{ workflow: 'quote-tracker-servicem8', stage: 'launch-session', outcome: 'failed', runId: expect.any(String) }],
      [{ workflow: 'quote-tracker-servicem8', stage: 'launch-render', outcome: 'succeeded', runId: expect.any(String) }],
    ])
  })

  it.each(['application/x-www-form-urlencoded', 'application/x-www-form-urlencoded; charset=UTF-8'])('verifies the unchanged compact JWT under %s', async contentType => {
    const verifyLaunch = vi.fn(verifyOpsLaunch)
    const { deps, handlers } = fixture({ verifyLaunch })
    const token = signedNativeEvent()
    const response = await handlers.launch(new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', {
      method: 'POST', headers: { 'Content-Type': contentType }, body: token,
    }))
    expect(response.status).toBe(200)
    expect(verifyLaunch).toHaveBeenCalledExactlyOnceWith(token, config, new Date('2026-12-01T21:00:00.000Z'))
    expect(deps.actor).toHaveBeenCalledWith(actor.staffUuid)
    expect(deps.consume).toHaveBeenCalledOnce()
    expect(deps.issueSession).toHaveBeenCalledOnce()
  })

  it.each([
    ['wrong signature', (): string => signedNativeEvent({}, 'fictional-wrong-secret')],
    ['wrong account', (): string => signedNativeEvent({ auth: { accountUUID: row.jobUuid, staffUUID: actor.staffUuid } })],
    ['expired issue time', (): string => signedNativeEvent({ iat: 0 })],
    ['missing launch ID', (): string => signedNativeEvent({ jti: undefined })],
    ['form-wrapped token', (): string => new URLSearchParams({ event: signedNativeEvent() }).toString()],
    ['unsigned body', (): string => '{}'],
  ] as const)('rejects %s before staff or source reads', async (_label, body) => {
    const { deps, handlers } = fixture({ verifyLaunch: verifyOpsLaunch })
    const response = await handlers.launch(new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body(),
    }))
    expect(response.status).toBe(403)
    expect(deps.actor).not.toHaveBeenCalled()
    expect(deps.consume).not.toHaveBeenCalled()
    expect(deps.issueSession).not.toHaveBeenCalled()
  })

  it('still rejects an already consumed signed launch', async () => {
    const { deps, handlers } = fixture({ verifyLaunch: verifyOpsLaunch, consume: async () => false })
    const response = await handlers.launch(new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: signedNativeEvent(),
    }))
    expect(response.status).toBe(409)
    expect(deps.issueSession).not.toHaveBeenCalled()
  })

  it.each([undefined, 'x'.repeat(16385), new Uint8Array([255, 254])])('retains bounded, complete UTF-8 body requirements', async body => {
    const verifyLaunch = vi.fn(verifyOpsLaunch)
    const { deps, handlers } = fixture({ verifyLaunch })
    const response = await handlers.launch(new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    }))
    expect(response.status).toBe(400)
    expect(verifyLaunch).not.toHaveBeenCalled()
    expect(deps.actor).not.toHaveBeenCalled()
  })

  it('does not broaden the launch endpoint to other content types', async () => {
    const { deps, handlers } = fixture({ verifyLaunch: verifyOpsLaunch })
    const response = await handlers.launch(new Request('https://www.rgtools.co.nz/api/ops-dashboard/events', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: signedNativeEvent(),
    }))
    expect(response.status).toBe(400)
    expect(deps.actor).not.toHaveBeenCalled()
  })
})

describe('Ops Dashboard staff and domain boundary', () => {
  it('shows Loss Review alongside Work Orders on the mapped Staff home', async () => {
    const staff: OpsActor = { ...actor, role: 'staff' }
    const { deps, handlers } = fixture({ actor: async () => staff })
    expect((await handlers.launch(launchRequest())).status).toBe(200)
    expect(deps.render).toHaveBeenCalledWith({ view: 'home' }, expect.objectContaining({ canReviewLosses: true }))
    const response = await handlers.view(formRequest({ session: 'session-token', command: 'navigate', view: 'work-orders' }))
    expect(response.status).toBe(200)
    expect(deps.latestWorkOrders).toHaveBeenCalledOnce()
  })
  it('denies every Loss Review command when the staff link no longer matches the session', async () => {
    const staff: OpsActor = { ...actor, id: row.jobUuid, role: 'staff' }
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
  it('lets linked Staff open and save a review, then denies their session after unlinking', async () => {
    const staff = { ...actor, role: 'staff' as const }
    let linked = true
    const { deps, handlers } = fixture({
      actor: async () => linked ? staff : null,
      verifyLaunch: verifyOpsLaunch,
      issueSession: issueOpsSession,
      verifySession: verifyOpsSession,
      render: renderOpsScreen,
    })
    const launch = await handlers.launch(launchRequest(signedNativeEvent()))
    expect(launch.status).toBe(200)
    const { eventResponse } = await launch.json()
    expect(eventResponse).toContain('>Loss Review<')
    const token = eventResponse.match(/name="session" value="([^"]+)"/)?.[1]
    expect(token).toBeTruthy()
    const send = (fields: Record<string, string>) => handlers.view(formRequest({ session: token!, ...fields }))
    const queue = await send({ command: 'navigate', view: 'loss-review' })
    expect(queue.status).toBe(200)
    expect(await queue.text()).toContain(row.jobNumber)
    expect((await send({ command: 'navigate', view: 'loss-detail', jobUuid: row.jobUuid })).status).toBe(200)
    expect((await send({ command: 'version', view: 'loss-review' })).status).toBe(200)
    const save = { command: 'save-review', jobUuid: input.jobUuid, expectedRevision: String(input.expectedRevision),
      expectedSnapshotId: input.expectedSnapshotId, requestId: input.requestId, action: 'correct', outcome: 'Unknown', explanation: 'No reliable evidence.' }
    const saved = await send(save)
    expect(saved.status).toBe(200)
    expect(await saved.text()).toContain('Decision saved. Revision 1.')
    expect(deps.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ jobUuid: row.jobUuid }), { id: staff.id, name: staff.name })

    expect((await send({ command: 'navigate', view: 'work-orders' })).status).toBe(200)
    linked = false
    expect((await send({ command: 'navigate', view: 'loss-review' })).status).toBe(403)
    expect((await send({ command: 'version', view: 'loss-review' })).status).toBe(403)
    expect((await send(save)).status).toBe(403)
    expect(deps.save).toHaveBeenCalledOnce()
  })
  it('denies a direct Loss Review job launch for unmapped staff before reading the case', async () => {
    const { deps, handlers } = fixture({ actor: async () => null,
      verifyLaunch: () => ({ eventName: 'ops_loss_review', accountUuid, staffUuid: actor.staffUuid, replayId: actor.id, expiresAt: session.expiresAt, jobUuid: row.jobUuid }) })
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
  it('saves Unknown directly for a linked admin and reports the saved revision', async () => {
    const staffName = vi.fn(async () => 'ServiceM8 Staff Member')
    const { deps, handlers } = fixture({ staffName })
    const draft = { session: 'session-token', command: 'save-review', jobUuid: input.jobUuid,
      expectedRevision: String(input.expectedRevision), expectedSnapshotId: input.expectedSnapshotId, requestId: input.requestId,
      action: 'correct', outcome: 'Unknown', explanation: 'No reliable evidence.' }
    expect((await handlers.view(formRequest(draft))).status).toBe(200)
    expect(deps.issuePreview).not.toHaveBeenCalled()
    expect(deps.verifyPreview).not.toHaveBeenCalled()
    expect(staffName).toHaveBeenCalledWith(session.staffUuid)
    expect(deps.save).toHaveBeenCalledWith(expect.objectContaining({ action: 'correct', explanation: 'No reliable evidence.',
      values: expect.objectContaining({ outcome: 'Unknown', clientReason: 'Unknown' }) }), { id: actor.id, name: 'ServiceM8 Staff Member' })
    expect(deps.render).toHaveBeenCalledWith(expect.objectContaining({ notice: 'Decision saved. Revision 1.' }), expect.any(Object))
  })
  it('labels the linked RGTools username if ServiceM8 cannot supply a name', async () => {
    const { deps, handlers } = fixture({ staffName: async () => null })
    const response = await handlers.view(formRequest({ session: 'session-token', command: 'save', previewToken: 'bound-preview' }))
    expect(response.status).toBe(200)
    expect(deps.save).toHaveBeenCalledWith(input, { id: actor.id, name: `RGTools user: ${actor.name}` })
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
