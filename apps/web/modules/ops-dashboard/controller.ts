import { randomBytes } from 'node:crypto'
import { getOpsConfig } from './config'
import { OpsAuthError, issueOpsPreview, issueOpsSession, verifyOpsLaunch, verifyOpsPreview, verifyOpsSession } from './auth'
import { consumeOpsLaunch, resolveOpsActor, type OpsActor } from './store'
import { parseOpsSubmission } from './forms'
import { renderOpsScreen } from './html'
import type { OpsLossNavigation, OpsNavigation, OpsRenderContext, OpsScreen } from './contracts'
import { readLatestPublication, readPublicationChanges, readPublicationHistory, readPublicationVersion } from '@/modules/kanban/publication-store'
import { dispatchWorkOrdersRefresh } from '@/modules/kanban/bot-refresh-service'
import { readBoard6PublicationVersion, readLatestBoard6PublicationMeta } from '@/modules/loss-review/kanban-store'
import { readLossReviewCase, readLossReviewCases, saveLossReviewDecision } from '@/modules/loss-review/repository'
import { LossReviewError, validateDecision, type SaveDecisionInput } from '@/modules/loss-review/domain'

const MAX_FORM_BYTES = 2 * 1024 * 1024
const defaults = {
  config: getOpsConfig,
  actor: resolveOpsActor,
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
  parse: parseOpsSubmission,
  now: () => new Date(),
}
export type OpsDependencies = typeof defaults

class RequestError extends Error {
  constructor(message: string, readonly reason: 'content-type' | 'body-limit' | 'body-missing' | 'invalid-text' | 'request' = 'request') { super(message) }
}
class AccessError extends Error {}

const diagnosticRequestTypes = new Map([
  ['', 'missing'], ['application/jwt', 'jwt'], ['text/plain', 'text'], ['application/json', 'json'],
  ['application/x-www-form-urlencoded', 'form-urlencoded'], ['multipart/form-data', 'multipart'], ['application/octet-stream', 'binary'],
])

async function boundedBody(request: Request, limit: number): Promise<string> {
  const length = request.headers.get('content-length')
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) throw new RequestError('Request is too large.', 'body-limit')
  const reader = request.body?.getReader()
  if (!reader) throw new RequestError('A complete request is required.', 'body-missing')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new RequestError('Request is too large.', 'body-limit')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => undefined) }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new RequestError('Request text is invalid.', 'invalid-text') }
}

const headers = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
}
function errorResponse(status: number, message: string) {
  return new Response(message, { status, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } })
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
  function requireView(actor: OpsActor, view: OpsNavigation['view']) {
    if (!['admin', 'staff'].includes(actor.role) || (view === 'loss-review' || view === 'loss-detail') && actor.role !== 'admin') throw new AccessError()
  }
  function renderContext(session: string, actor: OpsActor, origin: string, expiresAt: number, launchNavigation?: OpsNavigation): OpsRenderContext {
    return { session, actionUrl: `${origin}/api/ops-dashboard/view`, reviewerName: actor.name,
      canReviewLosses: actor.role === 'admin', scriptNonce: randomBytes(24).toString('base64url'), sessionExpiresAt: expiresAt,
      ...(launchNavigation ? { launchNavigation } : {}) }
  }
  async function navigationScreen(navigation: OpsNavigation): Promise<OpsScreen> {
    if (navigation.view === 'home') return { view: 'home' }
    if (navigation.view === 'work-orders') {
      const [latest, history, selected] = await Promise.all([
        deps.latestWorkOrders(), deps.history(navigation.historyPage ?? 1), navigation.publication ? deps.changes(navigation.publication) : null,
      ])
      return { view: 'work-orders', latest, navigation, history, selected, publicationVersion: latest?.publication.publicationId ?? null }
    }
    if (navigation.view === 'loss-review') {
      const [cases, source] = await Promise.all([deps.losses(), deps.latestLosses()])
      return { view: 'loss-review', cases, source, navigation, publicationVersion: source?.publicationId ?? null }
    }
    const row = navigation.jobUuid ? await deps.loss(navigation.jobUuid) : null
    return row ? { view: 'loss-detail', row, returnTo: navigation.returnTo, publicationVersion: await deps.lossVersion() }
      : { view: 'error', title: 'Review unavailable', message: 'No saved loss review exists for this job.' }
  }
  return {
    async launch(request: Request): Promise<Response> {
      const config = deps.config()
      if (!config) return errorResponse(404, 'RGTools is not enabled.')
      try {
        const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
        if (contentType && !['application/jwt', 'text/plain', 'application/json'].includes(contentType)) throw new RequestError('A signed ServiceM8 event is required.', 'content-type')
        const launch = deps.verifyLaunch(await boundedBody(request, 16384), config, deps.now())
        const actor = await deps.actor(launch.staffUuid)
        if (!actor) throw new AccessError()
        const navigation: OpsNavigation = launch.jobUuid ? { view: 'loss-detail', jobUuid: launch.jobUuid } : { view: 'home' }
        requireView(actor, navigation.view)
        if (!await deps.consume(launch.replayId, actor)) return errorResponse(409, 'Open RGTools again from ServiceM8. This launch was already used.')
        const session = deps.issueSession({ accountUuid: launch.accountUuid, staffUuid: launch.staffUuid, userId: actor.id }, config, deps.now())
        const context = renderContext(session, actor, config.baseUrl, Math.floor(deps.now().getTime() / 1000) + 600, navigation)
        const screen = await navigationScreen(navigation)
        return Response.json({ eventResponse: deps.render(screen, context) }, { headers })
      } catch (error) {
        if (error instanceof RequestError) {
          if (process.env.OPS_DASHBOARD_DIAGNOSTICS === 'true') {
            const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
            console.warn('[DEBUG-rg413-native]', { reason: error.reason, requestType: diagnosticRequestTypes.get(contentType) ?? 'other' })
          }
          return errorResponse(400, error.message)
        }
        if (error instanceof AccessError || error instanceof OpsAuthError) return errorResponse(403, 'Open RGTools from an authorised ServiceM8 account and staff login.')
        return errorResponse(503, 'The dashboard could not load. No source data was changed.')
      }
    },
    async view(request: Request): Promise<Response> {
      const config = deps.config()
      if (!config) return errorResponse(404, 'RGTools is not enabled.')
      let context: OpsRenderContext | undefined
      let input: SaveDecisionInput | undefined
      let returnTo: OpsLossNavigation | undefined
      try {
        if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') throw new RequestError('An RGTools form is required.')
        const form = new FormData()
        for (const [key, value] of new URLSearchParams(await boundedBody(request, MAX_FORM_BYTES))) form.append(key, value)
        const submission = deps.parse(form)
        const session = deps.verifySession(submission.session, config, deps.now())
        const actor = await deps.actor(session.staffUuid)
        if (!actor || actor.id !== session.userId) throw new AccessError()
        const command = submission.command
        const view = command.kind === 'navigate' ? command.navigation.view : command.kind === 'version' ? command.view
          : command.kind === 'refresh-work-orders' ? 'work-orders' : 'loss-detail'
        requireView(actor, view)
        context = renderContext(submission.session, actor, config.baseUrl, session.expiresAt)
        if (command.kind === 'version') return Response.json({ version: await (command.view === 'work-orders' ? deps.workOrdersVersion() : deps.lossVersion()) }, { headers })
        if (command.kind === 'refresh-work-orders') return Response.json(await deps.refresh(), { headers })
        if (command.kind === 'navigate') return htmlResponse(deps.render(await navigationScreen(command.navigation), context), config.baseUrl, context.scriptNonce)
        returnTo = submission.returnTo
        input = command.kind === 'save'
          ? deps.verifyPreview(command.previewToken, session, config, deps.now())
          : command.input
        const row = await deps.loss(input.jobUuid)
        if (!row) return htmlResponse(deps.render({ view: 'error', title: 'Review unavailable', message: 'No saved loss review exists for this job.' }, context), config.baseUrl, context.scriptNonce, 404)
        const publicationVersion = await deps.lossVersion()
        if (command.kind === 'preview') {
          const result = validateDecision(input, row, actor, deps.now())
          const token = deps.issuePreview(input, session, config, deps.now())
          return htmlResponse(deps.render({ view: 'loss-detail', row, returnTo, publicationVersion, preview: { input, ...result, token } }, context), config.baseUrl, context.scriptNonce)
        }
        // The domain transaction rechecks revision/snapshot and immutable request identity.
        await deps.save(input, { id: actor.id, name: actor.name })
        const updated = await deps.loss(input.jobUuid)
        if (!updated) throw new Error('Saved review readback unavailable')
        return htmlResponse(deps.render({ view: 'loss-detail', row: updated, returnTo, publicationVersion, notice: 'Decision saved.' }, context), config.baseUrl, context.scriptNonce)
      } catch (error) {
        if (error instanceof RequestError) return errorResponse(400, error.message)
        if (!context || error instanceof AccessError || error instanceof OpsAuthError) return errorResponse(403, 'Open RGTools again from your authorised ServiceM8 login.')
        if (input && error instanceof LossReviewError) {
          const row = await deps.loss(input.jobUuid).catch(() => null)
          if (row) return htmlResponse(deps.render({ view: 'loss-detail', row, returnTo, publicationVersion: await deps.lossVersion().catch(() => null), draft: input, error: error.message }, context), config.baseUrl, context.scriptNonce, error.code === 'conflict' ? 409 : 400)
        }
        return htmlResponse(deps.render({ view: 'error', title: 'Dashboard unavailable', message: 'The request could not complete. Reopen RGTools before trying again.' }, context), config.baseUrl, context.scriptNonce, 503)
      }
    },
  }
}

export const handleOpsLaunch = (request: Request) => createOpsHandlers().launch(request)
export const handleOpsView = (request: Request) => createOpsHandlers().view(request)
