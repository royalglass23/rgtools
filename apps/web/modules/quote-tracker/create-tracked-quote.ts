import { createHash, randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'

import { quotes } from '@rgtools/db/schema'
import { resetNotificationState } from './reset-notification-state'
import { leads } from '@rgtools/db/schema-leads'
import { db } from '@/lib/db'
import { logAudit } from '@/lib/audit-db'
import {
  createServiceM8RequestFromEnv,
  getJobQuoteMeta,
  getQuoteAttachmentPdf,
  produceQuotePdf,
  resolveJobUuid,
} from '@/lib/servicem8/client'
import { generateShortCode } from '@/lib/short-code'
import { getStorage, getStorageDriver } from '@/lib/storage'
import { resolveClient } from '@/modules/clients/client-resolver'
import { isQuoteGenerationAllowed } from '@/modules/ops-dashboard/config'

import { isActiveLink, resolveExpiry, type ExpiryPreset } from './expiry'
import {
  isProposalPilotCode, isProposalPilotJob, isProposalStorageKey, matchesProposalPilotArtifact, proposalPilotStorageKey,
  PROPOSAL_PILOT_CODE_PREFIX, PROPOSAL_PILOT_JOB_NUMBER, PROPOSAL_PILOT_SOURCE_KEY, PROPOSAL_PILOT_TOTAL,
} from './proposal-pilot'

type NativeQuoteIntent = { kind: 'create'; generateProposal?: true } | { kind: 'reactivate'; revision: string }

export type CreateTrackedQuoteOptions = {
  jobUuid?: string
  jobNumber?: string
  leadId?: string
  ownerUserId?: string | null
  expiry?: ExpiryPreset | { customDate: string }
  refresh?: boolean
  nativeIntent?: NativeQuoteIntent
  generateQuotePdf?: boolean
}

export type CreateTrackedQuoteResult =
  | {
      ok: true
      quoteId: string
      shortCode: string
      link: string
      expiresAt: Date
      clientName: string
      jobAddress: string | null
      quoteValue: string
      storageDriver: string
    }
  | {
      ok: false
      reason: 'job_not_found' | 'no_quote_pdf' | 'confirmation_required' | 'no_saved_billing_items' | 'quote_generation_not_permitted' | 'proposal_pilot_blocked'
      message: string
      jobNumber?: string | null
    }
  | { ok: false; reason: 'quote_exists'; message: string; link: string; expiresAt: Date | null }

export type TrackedQuoteLinkState = (
  | { kind: 'live'; link: string; expiresAt: Date | null; warning?: string }
  | { kind: 'reactivation'; revision: string }
  | { kind: 'missing' }
  | { kind: 'blocked'; message: string }
) & { jobNumber?: string | null }

function isShortCodeCollision(err: unknown): boolean {
  const failure = err as { code?: string; constraint?: string; cause?: unknown } | null
  const pg = (failure?.cause ?? failure) as { code?: string; constraint?: string } | null
  return pg?.code === '23505' && pg.constraint === 'quotes_short_code_unique'
}

async function resolveJobUuidFromOptions(opts: CreateTrackedQuoteOptions): Promise<string | null> {
  if (opts.jobUuid) return opts.jobUuid

  if (opts.jobNumber) {
    const request = createServiceM8RequestFromEnv()
    return resolveJobUuid({ jobNumber: opts.jobNumber }, request)
  }

  if (opts.leadId) {
    const [lead] = await db
      .select({ servicem8JobUuid: leads.servicem8JobUuid })
      .from(leads)
      .where(eq(leads.id, opts.leadId))
      .limit(1)

    return lead?.servicem8JobUuid ?? null
  }

  return null
}

function viewerLink(shortCode: string): string {
  const baseUrl = process.env.VIEWER_BASE_URL ?? 'https://quotes.royalglass.co.nz'
  return `${baseUrl}/q/${shortCode}`
}

async function findExistingQuote(jobUuid: string, database: Pick<typeof db, 'select'> = db, lock = false) {
  const query = database
    .select({
      id: quotes.id,
      shortCode: quotes.shortCode,
      expiresAt: quotes.expiresAt,
      archivedAt: quotes.archivedAt,
      updatedAt: quotes.updatedAt,
      pdfStorageKey: quotes.pdfStorageKey,
      workOrderId: quotes.workOrderId,
    })
    .from(quotes)
    .where(isProposalPilotJob(jobUuid) ? sql`lower(${quotes.servicem8Uuid}) = ${jobUuid.toLowerCase()}` : eq(quotes.servicem8Uuid, jobUuid))
    .limit(1)

  const [existing] = await (lock ? query.for('update') : query)
  return existing ?? null
}

function linkState(existing: Awaited<ReturnType<typeof findExistingQuote>>): TrackedQuoteLinkState {
  if (!existing) return { kind: 'missing' }
  const jobNumber = existing.workOrderId
  if (existing.shortCode && existing.pdfStorageKey && isActiveLink(existing.expiresAt, existing.archivedAt)) {
    return { kind: 'live', link: viewerLink(existing.shortCode), expiresAt: existing.expiresAt, jobNumber }
  }
  const revision = createHash('sha256').update(JSON.stringify(existing)).digest('base64url')
  return { kind: 'reactivation', revision, jobNumber }
}

const existingLinkMessage = 'This job already has a tracked link. The proposal pilot cannot replace or reactivate it.'

export async function getTrackedQuoteLinkState(jobUuid: string): Promise<TrackedQuoteLinkState> {
  const existing = await findExistingQuote(jobUuid)
  const state = linkState(existing)
  if (existing) {
    const internalCode = isProposalStorageKey(existing.pdfStorageKey) ||
      (existing.workOrderId === PROPOSAL_PILOT_JOB_NUMBER && isProposalPilotCode(existing.shortCode))
    if (state.kind !== 'live' && (isProposalPilotJob(jobUuid) || internalCode)) {
      return { kind: 'blocked', message: existingLinkMessage, jobNumber: state.jobNumber }
    }
    if (state.kind === 'live' && isProposalPilotJob(jobUuid) && !internalCode) {
      return { ...state, warning: existingLinkMessage }
    }
  }
  return state
}

async function deleteUnusedPdf(storage: ReturnType<typeof getStorage>, key: string) {
  try {
    await storage.delete(key)
  } catch {
    console.warn('Could not remove an unused tracked quote PDF.')
  }
}

export async function createTrackedQuote(
  opts: CreateTrackedQuoteOptions,
): Promise<CreateTrackedQuoteResult> {
  const resolvedUuid = await resolveJobUuidFromOptions(opts)
  if (!resolvedUuid) {
    return { ok: false, reason: 'job_not_found', message: 'No matching ServiceM8 job found.' }
  }

  const targetPilot = isProposalPilotJob(resolvedUuid)
  const jobUuid = targetPilot ? resolvedUuid.toLowerCase() : resolvedUuid
  const proposalIntent = opts.nativeIntent?.kind === 'create' && opts.nativeIntent.generateProposal === true
  if (proposalIntent && !targetPilot) {
    return { ok: false, reason: 'proposal_pilot_blocked', message: 'The internal proposal pilot is disabled for this job.' }
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const pending: {
      upload?: { storage: ReturnType<typeof getStorage>; key: string; superseded: string | null }
      readyToCommit?: boolean
    } = {}
    let result: CreateTrackedQuoteResult
    try {
      result = await db.transaction<CreateTrackedQuoteResult>(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('quote-tracker'), hashtext(${jobUuid}))`)
        const existing = await findExistingQuote(jobUuid, tx, true)
        const state = linkState(existing)
        const pilot = targetPilot && proposalIntent && Boolean(opts.ownerUserId)
        const isExistingProposal = isProposalStorageKey(existing?.pdfStorageKey ?? null)
        if (targetPilot || isExistingProposal ||
            (existing?.workOrderId === PROPOSAL_PILOT_JOB_NUMBER && isProposalPilotCode(existing.shortCode))) {
          if (existing && (!isExistingProposal || state.kind !== 'live')) {
            return { ok: false, reason: 'proposal_pilot_blocked', message: existingLinkMessage, jobNumber: state.jobNumber }
          }
          if (existing && state.kind === 'live') {
            return { ok: false, reason: 'quote_exists', message: 'An internal proposal link already exists for this job.', link: state.link, expiresAt: state.expiresAt }
          }
          if (!pilot) {
            return {
              ok: false, reason: 'proposal_pilot_blocked',
              message: 'Open Get quote link from the authorised ServiceM8 job to create this internal proposal.',
            }
          }
        }
        if ((!opts.refresh || opts.nativeIntent) && state.kind === 'live') {
          return {
            ok: false,
            reason: 'quote_exists',
            message: 'A live tracked quote already exists for this job.',
            link: state.link,
            expiresAt: state.expiresAt,
          }
        }
        const intent = opts.nativeIntent
        const needsConfirmation = intent && (intent.kind === 'create'
          ? state.kind !== 'missing'
          : state.kind !== 'reactivation' || state.revision !== intent.revision)
        if (needsConfirmation) {
          return {
            ok: false, reason: 'confirmation_required', message: 'The tracked link changed. Review it before continuing.',
            jobNumber: state.jobNumber,
          }
        }

        const request = createServiceM8RequestFromEnv()
        const meta = await getJobQuoteMeta(jobUuid, request)
        if (pilot && (meta.jobUuid.toLowerCase() !== jobUuid.toLowerCase() || meta.jobNumber !== PROPOSAL_PILOT_JOB_NUMBER ||
            !meta.savedBilling || meta.savedBilling.count !== 1 || meta.savedBilling.totalIncGst.toFixed(2) !== PROPOSAL_PILOT_TOTAL)) {
          return {
            ok: false, reason: 'proposal_pilot_blocked',
            message: 'The job or saved quote total does not match the approved internal proposal.', jobNumber: meta.jobNumber,
          }
        }
        const mayGenerate = !pilot && intent?.kind === 'create' && opts.generateQuotePdf === true
          && isQuoteGenerationAllowed(jobUuid, process.env.OPS_DASHBOARD_QUOTE_GENERATION_JOB_UUID)
        const attachment = pilot ? null : await getQuoteAttachmentPdf(jobUuid, request, mayGenerate)
        let pdf: Buffer | null = attachment ? Buffer.from(attachment.bytes) : null
        let quoteValue = pilot ? PROPOSAL_PILOT_TOTAL : meta.totalIncGst.toFixed(2)
        if (!pdf && mayGenerate) {
          if (!meta.savedBilling) throw new Error('Could not verify the ServiceM8 job billing items')
          if (meta.savedBilling.count === 0) return {
            ok: false, reason: 'no_saved_billing_items',
            message: 'Save the billing items on this ServiceM8 job, then try again.', jobNumber: meta.jobNumber,
          }
          pdf = await produceQuotePdf(jobUuid)
          if (!pdf) return {
            ok: false, reason: 'quote_generation_not_permitted',
            message: 'ServiceM8 did not allow RGTools to generate this quote. Save a quote PDF to the job diary in ServiceM8, then try again.',
            jobNumber: meta.jobNumber,
          }
          quoteValue = meta.savedBilling.totalIncGst.toFixed(2)
        }
        if (!pilot && !pdf) return {
          ok: false, reason: 'no_quote_pdf', message: 'Generate the quote in ServiceM8 first.', jobNumber: meta.jobNumber,
        }

        const expiresAt = pilot ? resolveExpiry('1d')
          : opts.refresh && !intent && existing?.expiresAt ? existing.expiresAt : resolveExpiry(opts.expiry)
        const storageDriver = getStorageDriver()
        const clientName = pilot ? 'Royal Glass internal proposal' : meta.clientName ?? 'Quote'
        const linkedClient = !pilot && meta.companyUuid ? await resolveClient(tx, {
          servicem8CompanyUuid: meta.companyUuid,
          clientName,
          companyName: meta.clientName,
          servicem8SourceSnapshot: {
            source: 'quote-tracker',
            jobUuid: meta.jobUuid,
            jobNumber: meta.jobNumber,
            status: meta.status,
            companyUuid: meta.companyUuid,
            clientName: meta.clientName,
            jobDescription: meta.jobDescription,
            jobAddress: meta.jobAddress,
            quoteValue: meta.quoteValue,
          },
        }) : null

        const shortCode = existing?.shortCode ?? (pilot ? PROPOSAL_PILOT_CODE_PREFIX + generateShortCode(8) : generateShortCode(8))
        const pdfStorageKey = pilot ? proposalPilotStorageKey(shortCode) : `quotes/${shortCode}/${randomUUID()}.pdf`
        const storage = getStorage()
        const artifact = pilot ? await storage.get(PROPOSAL_PILOT_SOURCE_KEY) : pdf
        if (!artifact || (pilot && !matchesProposalPilotArtifact(artifact))) {
          return {
            ok: false, reason: 'proposal_pilot_blocked',
            message: 'The approved internal proposal is unavailable. No link was created.', jobNumber: meta.jobNumber,
          }
        }
        pending.upload = { storage, key: pdfStorageKey, superseded: existing?.pdfStorageKey ?? null }
        await storage.put(pdfStorageKey, artifact, pilot ? 'text/html; charset=utf-8' : 'application/pdf')

        const fields = {
          clientId: linkedClient?.clientId ?? null,
          servicem8CompanyUuid: pilot ? null : meta.companyUuid ?? null,
          shortCode,
          clientName,
          companyName: pilot ? null : meta.clientName,
          jobDescription: pilot ? null : meta.jobDescription,
          jobAddress: pilot ? null : meta.jobAddress,
          quoteValue,
          pdfStorageKey,
          expiresAt,
          ownerUserId: opts.ownerUserId ?? null,
          workOrderId: meta.jobNumber ?? null,
          updatedAt: new Date(),
          ...(pilot ? { highIntentNotifiedAt: new Date() } : {}),
        }
        const [row] = await tx.insert(quotes).values({
          ...fields,
          servicem8Uuid: jobUuid,
          emailGateEnabled: false,
        }).onConflictDoUpdate({
          target: quotes.servicem8Uuid,
          set: fields,
        }).returning({ id: quotes.id, shortCode: quotes.shortCode })
        const quoteId = row.id
        const finalShortCode = row.shortCode ?? shortCode

        if (!pilot) await resetNotificationState(quoteId, tx)
        await logAudit({
          actorId: opts.ownerUserId ?? null,
          entityType: 'quote',
          action: 'quote.tracked_created',
          targetId: quoteId,
          before: null,
          after: { jobUuid, shortCode: finalShortCode, storageDriver },
        }, tx)
        pending.readyToCommit = true
        return {
          ok: true,
          quoteId,
          shortCode: finalShortCode,
          link: viewerLink(finalShortCode),
          expiresAt,
          clientName,
          jobAddress: pilot ? null : meta.jobAddress ?? null,
          quoteValue,
          storageDriver,
        }
      })
    } catch (err) {
      // A lost COMMIT acknowledgement can still leave the new object published.
      const { upload, readyToCommit } = pending
      if (upload && !readyToCommit) await deleteUnusedPdf(upload.storage, upload.key)
      if (isShortCodeCollision(err)) continue
      throw err
    }
    const { upload } = pending
    if (upload?.superseded) await deleteUnusedPdf(upload.storage, upload.superseded)
    return result
  }

  throw new Error('Unable to create tracked quote after 5 short-code attempts.')
}
