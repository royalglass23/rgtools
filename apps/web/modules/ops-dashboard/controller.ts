import { getOpsConfig } from './config'
import { OpsAuthError, issueOpsPreview, issueOpsSession, verifyOpsLaunch, verifyOpsPreview, verifyOpsSession } from './auth'
import { consumeOpsLaunch, resolveOpsActor } from './store'
import { parseOpsSubmission } from './forms'
import { renderOpsScreen } from './html'
import type { OpsNavigation, OpsRenderContext, OpsScreen } from './contracts'
import { readLatestPublication } from '@/modules/kanban/publication-store'
import { readLatestBoard6PublicationMeta } from '@/modules/loss-review/kanban-store'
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
  latestLosses: () => readLatestBoard6PublicationMeta(),
  losses: () => readLossReviewCases(),
  loss: (jobUuid: string) => readLossReviewCase(jobUuid),
  save: (input: SaveDecisionInput, actor: { id: string; name: string }) => saveLossReviewDecision(input, actor),
  render: renderOpsScreen,
  parse: parseOpsSubmission,
  now: () => new Date(),
}
export type OpsDependencies = typeof defaults

class RequestError extends Error {}
class AccessError extends Error {}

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
function htmlResponse(html: string, origin: string, status = 200) {
  return new Response(html, { status, headers: {
    ...headers, 'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline' https://platform.servicem8.com; form-action ${origin}; frame-ancestors https://*.servicem8.com; base-uri 'none'; object-src 'none'`,
  } })
}

/** ServiceM8 presentation adapter; all operational sources and review transactions retain their owners. */
export function createOpsHandlers(overrides: Partial<OpsDependencies> = {}) {
  const deps = { ...defaults, ...overrides }
  async function navigationScreen(navigation: OpsNavigation): Promise<OpsScreen> {
    if (navigation.view === 'home') return { view: 'home' }
    if (navigation.view === 'work-orders') return { view: 'work-orders', latest: await deps.latestWorkOrders(), navigation }
    if (navigation.view === 'loss-review') {
      const [cases, source] = await Promise.all([deps.losses(), deps.latestLosses()])
      return { view: 'loss-review', cases, source, navigation }
    }
    const row = navigation.jobUuid ? await deps.loss(navigation.jobUuid) : null
    return row ? { view: 'loss-detail', row } : { view: 'error', title: 'Review unavailable', message: 'No saved loss review exists for this job.' }
  }
  return {
    async launch(request: Request): Promise<Response> {
      const config = deps.config()
      if (!config) return errorResponse(404, 'Ops Dashboard is not enabled.')
      try {
        const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
        if (contentType && !['application/jwt', 'text/plain', 'application/json'].includes(contentType)) throw new RequestError('A signed ServiceM8 event is required.')
        const launch = deps.verifyLaunch(await boundedBody(request, 16384), config, deps.now())
        const actor = await deps.actor(launch.staffUuid)
        if (!actor || actor.role !== 'admin') throw new AccessError()
        if (!await deps.consume(launch.replayId, actor)) return errorResponse(409, 'Open Ops Dashboard again from ServiceM8. This launch was already used.')
        const session = deps.issueSession({ accountUuid: launch.accountUuid, staffUuid: launch.staffUuid, userId: actor.id }, config, deps.now())
        const context: OpsRenderContext = { session, actionUrl: `${config.baseUrl}/api/ops-dashboard/view`, reviewerName: actor.name }
        const screen = await navigationScreen(launch.jobUuid ? { view: 'loss-detail', jobUuid: launch.jobUuid } : { view: 'home' })
        return Response.json({ eventResponse: deps.render(screen, context) }, { headers })
      } catch (error) {
        if (error instanceof RequestError) return errorResponse(400, error.message)
        if (error instanceof AccessError || error instanceof OpsAuthError) return errorResponse(403, 'Open Ops Dashboard from an authorised ServiceM8 account and staff login.')
        return errorResponse(503, 'The dashboard could not load. No source data was changed.')
      }
    },
    async view(request: Request): Promise<Response> {
      const config = deps.config()
      if (!config) return errorResponse(404, 'Ops Dashboard is not enabled.')
      let context: OpsRenderContext | undefined
      let input: SaveDecisionInput | undefined
      try {
        if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') throw new RequestError('An Ops Dashboard form is required.')
        const form = new FormData()
        for (const [key, value] of new URLSearchParams(await boundedBody(request, MAX_FORM_BYTES))) form.append(key, value)
        const submission = deps.parse(form)
        const session = deps.verifySession(submission.session, config, deps.now())
        const actor = await deps.actor(session.staffUuid)
        if (!actor || actor.role !== 'admin' || actor.id !== session.userId) throw new AccessError()
        context = { session: submission.session, actionUrl: `${config.baseUrl}/api/ops-dashboard/view`, reviewerName: actor.name }
        if (submission.command.kind === 'navigate') return htmlResponse(deps.render(await navigationScreen(submission.command.navigation), context), config.baseUrl)
        input = submission.command.kind === 'save'
          ? deps.verifyPreview(submission.command.previewToken, session, config, deps.now())
          : submission.command.input
        const row = await deps.loss(input.jobUuid)
        if (!row) return htmlResponse(deps.render({ view: 'error', title: 'Review unavailable', message: 'No saved loss review exists for this job.' }, context), config.baseUrl, 404)
        if (submission.command.kind === 'preview') {
          const result = validateDecision(input, row, actor, deps.now())
          const token = deps.issuePreview(input, session, config, deps.now())
          return htmlResponse(deps.render({ view: 'loss-detail', row, preview: { input, ...result, token } }, context), config.baseUrl)
        }
        // The domain transaction rechecks revision/snapshot and immutable request identity.
        await deps.save(input, { id: actor.id, name: actor.name })
        const updated = await deps.loss(input.jobUuid)
        if (!updated) throw new Error('Saved review readback unavailable')
        return htmlResponse(deps.render({ view: 'loss-detail', row: updated, notice: 'Decision saved.' }, context), config.baseUrl)
      } catch (error) {
        if (error instanceof RequestError) return errorResponse(400, error.message)
        if (!context) return errorResponse(403, 'Open Ops Dashboard again from your authorised ServiceM8 login.')
        if (input && error instanceof LossReviewError) {
          const row = await deps.loss(input.jobUuid).catch(() => null)
          if (row) return htmlResponse(deps.render({ view: 'loss-detail', row, draft: input, error: error.message }, context), config.baseUrl, error.code === 'conflict' ? 409 : 400)
        }
        return htmlResponse(deps.render({ view: 'error', title: 'Dashboard unavailable', message: 'The request could not complete. No source operation was requested; reopen the job before trying again.' }, context), config.baseUrl, 503)
      }
    },
  }
}

export const handleOpsLaunch = (request: Request) => createOpsHandlers().launch(request)
export const handleOpsView = (request: Request) => createOpsHandlers().view(request)
