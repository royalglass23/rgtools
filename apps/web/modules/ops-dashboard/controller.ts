import { randomBytes, randomUUID } from 'node:crypto'
import { getOpsConfig, isQuoteGenerationAllowed } from './config'
import { OpsAuthError, issueOpsPreview, issueOpsQuoteSession, issueOpsSession, verifyOpsLaunch, verifyOpsPreview, verifyOpsQuoteSession, verifyOpsSession, type OpsQuoteSession } from './auth'
import type { OpsConfig } from './config'
import { consumeOpsLaunch, lookupOpsStaffName, resolveOpsActor, type OpsActor } from './store'
import { parseOpsSubmission } from './forms'
import { renderOpsScreen } from './html'
import type { OpsLossDetail, OpsLossNavigation, OpsNavigation, OpsRenderContext, OpsScreen } from './contracts'
import { readLatestPublication, readPublicationChanges, readPublicationHistory, readPublicationVersion } from '@/modules/kanban/publication-store'
import { dispatchWorkOrdersRefresh } from '@/modules/kanban/bot-refresh-service'
import { readBoard6PublicationVersion, readLatestBoard6PublicationMeta } from '@/modules/loss-review/kanban-store'
import { readLossReviewCase, readLossReviewCases, saveLossReviewDecision } from '@/modules/loss-review/repository'
import { LossReviewError, validateDecision, type SaveDecisionInput } from '@/modules/loss-review/domain'
import { userCanAccessSlug } from '@/lib/access-db'
import { getTrackedQuoteOverview } from '@/modules/quote-tracker/overview-queries'
import { getQuoteDetail, listQuotes } from '@/modules/quote-tracker/queries'
import { parseOverviewPaging } from '@/modules/quote-tracker/overview'
import { parseTrackedIn } from '@/modules/quote-tracker/quote-period'
import { parseQuoteListFilters } from '@/modules/quote-tracker/list-filters'
import { quoteSearchParams } from './quote-navigation'
import { recordWorkflowEvent } from '@/modules/system-health/events'
import { createTrackedQuote, getTrackedQuoteLinkState } from '@/modules/quote-tracker/create-tracked-quote'
import { isProposalPilotJob } from '@/modules/quote-tracker/proposal-pilot'
import { getExpirySettings } from '@/modules/quote-tracker/settings-query'

const MAX_FORM_BYTES = 2 * 1024 * 1024
const defaults = {
  config: getOpsConfig,
  actor: resolveOpsActor,
  staffName: lookupOpsStaffName,
  canTrackQuotes: (userId: string) => userCanAccessSlug(userId, 'quote-tracker'),
  quoteOverview: getTrackedQuoteOverview,
  quoteList: listQuotes,
  quoteDetail: getQuoteDetail,
  quoteLinkState: getTrackedQuoteLinkState,
  createQuoteLink: createTrackedQuote,
  expirySettings: getExpirySettings,
  consume: consumeOpsLaunch,
  verifyLaunch: verifyOpsLaunch,
  issueSession: issueOpsSession,
  verifySession: verifyOpsSession,
  issuePreview: issueOpsPreview,
  verifyPreview: verifyOpsPreview,
  latestWorkOrders: () => readLatestPublication(),
  workOrdersVersion: () => readPublicationVersion(),
  history: (page: number) => readPublicationHistory(page),
  changes: (id: string) => readPublicationChanges(id),
  refresh: () => dispatchWorkOrdersRefresh(),
  latestLosses: () => readLatestBoard6PublicationMeta(),
  lossVersion: () => readBoard6PublicationVersion(),
  losses: () => readLossReviewCases(),
  loss: (jobUuid: string) => readLossReviewCase(jobUuid),
  save: (input: SaveDecisionInput, actor: { id: string; name: string }) => saveLossReviewDecision(input, actor),
  render: renderOpsScreen,
  recordWorkflow: recordWorkflowEvent,
  parse: parseOpsSubmission,
  now: () => new Date(),
}
export type OpsDependencies = typeof defaults

class RequestError extends Error {}
class AccessError extends Error {}

const quoteViews = { 'quote-tracker': 'overview', 'quote-list': 'list', 'quote-detail': 'detail' } as const
type QuoteView = typeof quoteViews[keyof typeof quoteViews]

async function boundedBody(request: Request, limit: number): Promise<string> {
  const length = request.headers.get('content-length')
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) throw new RequestError('Request is too large.')
  const reader = request.body?.getReader()
  if (!reader) throw new RequestError('A complete request is required.')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new RequestError('Request is too large.')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => undefined) }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new RequestError('Request text is invalid.') }
}

const headers = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
}
function errorResponse(status: number, message: string) {
  return new Response(message, { status, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } })
}
function quoteLaunchError(message: string) {
  return Response.json({ eventResponse: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Get quote link</title></head><body><h1>Get quote link</h1><p role="alert">${message}</p></body></html>` }, { headers })
}
function htmlResponse(html: string, origin: string, scriptNonce: string, status = 200) {
  return new Response(html, { status, headers: {
    ...headers, 'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline' https://platform.servicem8.com; script-src 'nonce-${scriptNonce}'; connect-src ${origin}; form-action ${origin}; frame-ancestors https://*.servicem8.com; base-uri 'none'; object-src 'none'`,
  } })
}

/** ServiceM8 presentation adapter; all operational sources and review transactions retain their owners. */
export function createOpsHandlers(overrides: Partial<OpsDependencies> = {}) {
  const deps = { ...defaults, ...overrides }
  function requireView(actor: OpsActor, view: OpsNavigation['view'], canTrackQuotes: boolean) {
    if (!['admin', 'staff'].includes(actor.role)) throw new AccessError()
    if (['quote-tracker', 'quote-list', 'quote-detail'].includes(view) && !canTrackQuotes) throw new AccessError()
  }
  function renderContext(session: string, actor: OpsActor, origin: string, expiresAt: number, canTrackQuotes: boolean, launchNavigation?: OpsNavigation): OpsRenderContext {
    return { session, actionUrl: `${origin}/api/ops-dashboard/view`, reviewerName: actor.name,
      canReviewLosses: true, canTrackQuotes, scriptNonce: randomBytes(24).toString('base64url'), sessionExpiresAt: expiresAt,
      ...(launchNavigation ? { launchNavigation } : {}) }
  }
  function renderQuoteLink(config: OpsConfig, actor: OpsActor, session: Omit<OpsQuoteSession, 'intent'>,
    state: Awaited<ReturnType<typeof getTrackedQuoteLinkState>>, message?: string, bootstrap = false) {
    const proposalPilot = state.kind === 'missing' && isProposalPilotJob(session.jobUuid)
    const generationAllowed = state.kind === 'missing' && !proposalPilot && isQuoteGenerationAllowed(session.jobUuid, config.quoteGenerationJobUuid)
    const intent: OpsQuoteSession['intent'] = state.kind === 'live' || state.kind === 'blocked' ? null
      : state.kind === 'reactivation' ? { kind: 'reactivate', revision: state.revision }
        : proposalPilot ? { kind: 'create', generateProposal: true }
          : generationAllowed ? { kind: 'create', generateQuotePdf: true } : { kind: 'create' }
    const token = issueOpsQuoteSession({ ...session, intent }, config, deps.now())
    const context = { ...renderContext(token, actor, config.baseUrl, session.expiresAt, true), quoteLinkBootstrap: bootstrap }
    const html = deps.render({ view: 'get-quote-link', state, generationAllowed, ...(proposalPilot ? { proposalPilot } : {}), ...(message ? { message } : {}) }, context)
    return { html, context }
  }
  async function quoteLinkView(config: OpsConfig, token: string, command: 'show-quote-link' | 'create-quote-link' | 'reactivate-quote-link') {
    if (!config.quoteLinkEnabled) return errorResponse(403, 'Get quote link is currently unavailable.')
    const session = verifyOpsQuoteSession(token, config, deps.now())
    const actor = await deps.actor(session.staffUuid)
    if (!actor || actor.id !== session.userId) throw new AccessError()
    requireView(actor, 'quote-tracker', await deps.canTrackQuotes(actor.id))
    const current = await deps.quoteLinkState(session.jobUuid).catch(() => null)
    if (!current) return errorResponse(503, 'Could not load the tracked quote. Try again.')
    const render = (state: typeof current, message?: string, status = 200) => {
      const result = renderQuoteLink(config, actor, session, state, message)
      return htmlResponse(result.html, config.baseUrl, result.context.scriptNonce, status)
    }
    if (command === 'show-quote-link') return render(current)
    const intent = session.intent
    if (!intent || command !== (intent.kind === 'create' ? 'create-quote-link' : 'reactivate-quote-link')) throw new AccessError()
    if (current.kind === 'live') return render(current)
    try {
      const { defaultPreset } = await deps.expirySettings()
      const generateQuotePdf = intent.kind === 'create' && intent.generateQuotePdf === true
        && isQuoteGenerationAllowed(session.jobUuid, config.quoteGenerationJobUuid)
      const result = await deps.createQuoteLink({ jobUuid: session.jobUuid, ownerUserId: actor.id, expiry: defaultPreset, nativeIntent: intent,
        ...(generateQuotePdf ? { generateQuotePdf: true } : {}) })
      if (result.ok || result.reason === 'quote_exists') {
        return render({ kind: 'live', link: result.link, expiresAt: result.expiresAt,
          jobNumber: current.jobNumber }, result.ok ? 'Tracked link ready.' : undefined)
      }
      if (result.reason === 'confirmation_required') {
        return render(await deps.quoteLinkState(session.jobUuid), 'The tracked quote changed. Review its current state before continuing.', 409)
      }
      return render({ ...current, jobNumber: result.jobNumber ?? current.jobNumber }, result.message, 400)
    } catch {
      return render(current, 'Could not create the tracked link. Try again.', 503)
    }
  }
  async function lossQueue(navigation: OpsNavigation, editor?: OpsLossDetail): Promise<OpsScreen> {
    const [cases, source] = await Promise.all([deps.losses(), deps.latestLosses()])
    return { view: 'loss-review', cases, source, navigation, publicationVersion: source?.publicationId ?? null, editor }
  }
  async function reviewScreen(detail: OpsLossDetail): Promise<OpsScreen> {
    if (!detail.returnTo?.inline) return detail
    const { q, page, pageSize, reviewState, outcome } = detail.returnTo
    return lossQueue({ view: 'loss-review', q, page, pageSize, reviewState, outcome }, detail)
  }
  async function navigationScreen(navigation: OpsNavigation): Promise<OpsScreen> {
    if (navigation.view === 'home') return { view: 'home' }
    if (navigation.view === 'quote-tracker') {
      const params = quoteSearchParams(navigation)
      return { view: 'quote-tracker', overview: await deps.quoteOverview(parseOverviewPaging(params), parseTrackedIn(params.trackedIn)), navigation }
    }
    if (navigation.view === 'quote-list') return { view: 'quote-list', result: await deps.quoteList(parseQuoteListFilters(quoteSearchParams(navigation))), navigation }
    if (navigation.view === 'quote-detail') {
      const detail = navigation.quoteId ? await deps.quoteDetail(navigation.quoteId) : null
      return detail ? { view: 'quote-detail', detail, navigation }
        : { view: 'error', title: 'Quote unavailable', message: 'No tracked quote exists for this identity.' }
    }
    if (navigation.view === 'work-orders') {
      const [latest, history, selected] = await Promise.all([
        deps.latestWorkOrders(), deps.history(navigation.historyPage ?? 1), navigation.publication ? deps.changes(navigation.publication) : null,
      ])
      return { view: 'work-orders', latest, navigation, history, selected, publicationVersion: latest?.publication.publicationId ?? null }
    }
    if (navigation.view === 'loss-review') return lossQueue(navigation)
    const row = navigation.jobUuid ? await deps.loss(navigation.jobUuid) : null
    return row ? reviewScreen({ view: 'loss-detail', row, returnTo: navigation.returnTo, publicationVersion: await deps.lossVersion() })
      : { view: 'error', title: 'Review unavailable', message: 'No saved loss review exists for this job.' }
  }
  return {
    async launch(request: Request): Promise<Response> {
      const config = deps.config()
      if (!config) return errorResponse(404, 'RGTools is not enabled.')
      let launchRun: { runId: string; stage: 'launch-access' | 'launch-session' | 'launch-render' } | undefined
      let quoteLaunch = false
      try {
        const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
        // ServiceM8 labels its compact JWT as form-urlencoded; never parse it as form fields.
        if (contentType && !['application/jwt', 'text/plain', 'application/json', 'application/x-www-form-urlencoded'].includes(contentType)) throw new RequestError('A signed ServiceM8 event is required.')
        const launch = deps.verifyLaunch(await boundedBody(request, 16384), config, deps.now())
        quoteLaunch = launch.eventName === 'ops_get_quote_link'
        if (launch.eventName === 'ops_get_quote_link' && !config.quoteLinkEnabled) return quoteLaunchError('Get quote link is currently unavailable.')
        if (!launch.jobUuid) launchRun = { runId: randomUUID(), stage: 'launch-access' }
        const actor = await deps.actor(launch.staffUuid)
        if (!actor) throw new AccessError()
        const canTrackQuotes = await deps.canTrackQuotes(actor.id)
        if (!canTrackQuotes) launchRun = undefined
        if (launch.eventName === 'ops_get_quote_link') {
          requireView(actor, 'quote-tracker', canTrackQuotes)
          if (!await deps.consume(launch.replayId, actor)) return quoteLaunchError('Open Get quote link again from ServiceM8.')
          const expiresAt = Math.floor(deps.now().getTime() / 1000) + 600
          const state = await deps.quoteLinkState(launch.jobUuid)
          const result = renderQuoteLink(config, actor, { accountUuid: launch.accountUuid, staffUuid: launch.staffUuid,
            userId: actor.id, jobUuid: launch.jobUuid, expiresAt }, state, undefined, true)
          return Response.json({ eventResponse: result.html }, { headers })
        }
        const navigation: OpsNavigation = launch.eventName === 'ops_loss_review' ? { view: 'loss-detail', jobUuid: launch.jobUuid } : { view: 'home' }
        requireView(actor, navigation.view, canTrackQuotes)
        if (launchRun) launchRun.stage = 'launch-session'
        if (!await deps.consume(launch.replayId, actor)) return errorResponse(409, 'Open RGTools again from ServiceM8. This launch was already used.')
        const session = deps.issueSession({ accountUuid: launch.accountUuid, staffUuid: launch.staffUuid, userId: actor.id }, config, deps.now())
        const context = renderContext(session, actor, config.baseUrl, Math.floor(deps.now().getTime() / 1000) + 600, canTrackQuotes, navigation)
        const screen = await navigationScreen(navigation)
        if (launchRun) launchRun.stage = 'launch-render'
        const response = Response.json({ eventResponse: deps.render(screen, context) }, { headers })
        if (launchRun) await deps.recordWorkflow({
          ...launchRun, workflow: 'quote-tracker-servicem8', outcome: 'succeeded',
        })
        return response
      } catch (error) {
        if (quoteLaunch) return quoteLaunchError(error instanceof AccessError
          ? 'Your ServiceM8 login does not have RGTools Quote Tracker access.'
          : 'Could not load the tracked quote. Open Get quote link again to retry.')
        if (error instanceof RequestError) return errorResponse(400, error.message)
        if (error instanceof AccessError || error instanceof OpsAuthError) return errorResponse(403, 'Open RGTools from an authorised ServiceM8 account and staff login.')
        if (launchRun) await deps.recordWorkflow({ ...launchRun, workflow: 'quote-tracker-servicem8', outcome: 'failed' })
        return errorResponse(503, 'The dashboard could not load. No source data was changed.')
      }
    },
    async view(request: Request): Promise<Response> {
      const config = deps.config()
      if (!config) return errorResponse(404, 'RGTools is not enabled.')
      let context: OpsRenderContext | undefined
      let input: SaveDecisionInput | undefined
      let returnTo: OpsLossNavigation | undefined
      let quoteRun: { runId: string; view: QuoteView; step: 'access' | 'data' | 'render' } | undefined
      try {
        if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') throw new RequestError('An RGTools form is required.')
        const form = new FormData()
        for (const [key, value] of new URLSearchParams(await boundedBody(request, MAX_FORM_BYTES))) form.append(key, value)
        const submission = deps.parse(form)
        const command = submission.command
        if (command.kind === 'show-quote-link' || command.kind === 'create-quote-link' || command.kind === 'reactivate-quote-link') {
          return await quoteLinkView(config, submission.session, command.kind)
        }
        const session = deps.verifySession(submission.session, config, deps.now())
        if (command.kind === 'navigate' && Object.hasOwn(quoteViews, command.navigation.view)) {
          quoteRun = { runId: randomUUID(), view: quoteViews[command.navigation.view as keyof typeof quoteViews], step: 'access' }
        }
        const actor = await deps.actor(session.staffUuid)
        if (!actor || actor.id !== session.userId) throw new AccessError()
        const view = command.kind === 'navigate' ? command.navigation.view : command.kind === 'version' ? command.view
          : command.kind === 'refresh-work-orders' ? 'work-orders' : 'loss-detail'
        const canTrackQuotes = await deps.canTrackQuotes(actor.id)
        requireView(actor, view, canTrackQuotes)
        context = renderContext(submission.session, actor, config.baseUrl, session.expiresAt, canTrackQuotes)
        if (command.kind === 'version') return Response.json({ version: await (command.view === 'work-orders' ? deps.workOrdersVersion() : deps.lossVersion()) }, { headers })
        if (command.kind === 'refresh-work-orders') return Response.json(await deps.refresh(), { headers })
        if (command.kind === 'navigate') {
          if (quoteRun) quoteRun.step = 'data'
          const screen = await navigationScreen(command.navigation)
          if (quoteRun) quoteRun.step = 'render'
          const response = htmlResponse(deps.render(screen, context), config.baseUrl, context.scriptNonce)
          if (quoteRun && screen.view !== 'error') await deps.recordWorkflow({
            workflow: 'quote-tracker-servicem8', stage: `${quoteRun.view}-render`, outcome: 'succeeded', runId: quoteRun.runId,
          })
          return response
        }
        returnTo = submission.returnTo
        input = command.kind === 'save'
          ? deps.verifyPreview(command.previewToken, session, config, deps.now())
          : command.input
        const row = await deps.loss(input.jobUuid)
        if (!row) return htmlResponse(deps.render({ view: 'error', title: 'Review unavailable', message: 'No saved loss review exists for this job.' }, context), config.baseUrl, context.scriptNonce, 404)
        const publicationVersion = await deps.lossVersion()
        const reviewer = { id: actor.id, name: await deps.staffName(session.staffUuid) ?? `RGTools user: ${actor.name}` }
        if (command.kind === 'preview') {
          const result = validateDecision(input, row, reviewer, deps.now())
          const token = deps.issuePreview(input, session, config, deps.now())
          return htmlResponse(deps.render(await reviewScreen({ view: 'loss-detail', row, returnTo, publicationVersion, preview: { input, ...result, token } }), context), config.baseUrl, context.scriptNonce)
        }
        // The domain transaction rechecks revision/snapshot and immutable request identity.
        const saved = await deps.save(input, reviewer)
        const updated = await deps.loss(input.jobUuid)
        if (!updated) throw new Error('Saved review readback unavailable')
        return htmlResponse(deps.render(await reviewScreen({ view: 'loss-detail', row: updated, returnTo, publicationVersion, notice: `Decision saved. Revision ${saved.decision.revision}.` }), context), config.baseUrl, context.scriptNonce)
      } catch (error) {
        if (error instanceof RequestError) return errorResponse(400, error.message)
        if (quoteRun && !(error instanceof AccessError) && !(error instanceof OpsAuthError)) await deps.recordWorkflow({
          workflow: 'quote-tracker-servicem8', stage: `${quoteRun.view}-${quoteRun.step}`, outcome: 'failed', runId: quoteRun.runId,
        })
        if (!context || error instanceof AccessError || error instanceof OpsAuthError) return errorResponse(403, 'Open RGTools again from your authorised ServiceM8 login.')
        if (input && error instanceof LossReviewError) {
          const row = await deps.loss(input.jobUuid).catch(() => null)
          if (row) return htmlResponse(deps.render(await reviewScreen({ view: 'loss-detail', row, returnTo, publicationVersion: await deps.lossVersion().catch(() => null), draft: input, error: error.message }), context), config.baseUrl, context.scriptNonce, error.code === 'conflict' ? 409 : 400)
        }
        return htmlResponse(deps.render({ view: 'error', title: 'Dashboard unavailable', message: 'The request could not complete. Reopen RGTools before trying again.' }, context), config.baseUrl, context.scriptNonce, 503)
      }
    },
  }
}

export const handleOpsLaunch = (request: Request) => createOpsHandlers().launch(request)
export const handleOpsView = (request: Request) => createOpsHandlers().view(request)
