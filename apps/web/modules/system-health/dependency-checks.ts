import type { Workflow } from './workflows'
import { randomUUID } from 'node:crypto'
import { getStorage, getStorageDriver } from '@/lib/storage'
import { R2ConfigurationError, R2QuoteStorage } from '@/lib/storage/r2'
import { readPublishedPricing } from '@/modules/lead-intake/calculator/published-pricing'
import { checkDatabase, withinCheckBudget } from './database-check'
import { recordWorkflowEvent } from './events'

export const PUBLIC_CHECK_SOURCES = new Set([
  'system-health.cost-calculator.page',
  'system-health.cloudflare.viewer',
  'system-health.cloudflare.tracker',
])
export const DEPENDENCY_CHECK_SOURCES = new Set([
  ...PUBLIC_CHECK_SOURCES,
  'system-health.cost-calculator.pricing',
  'system-health.cloudflare.storage',
  'system-health.neon.database',
])

const PUBLIC_ENDPOINTS = {
  calculator: 'https://royalglass.co.nz/',
  viewer: 'https://quotes.royalglass.co.nz/privacy',
  tracker: 'https://track.royalglass.co.nz/track',
} as const

async function checkPage(request: typeof fetch, signal: AbortSignal) {
  const response = await request(PUBLIC_ENDPOINTS.calculator, { signal, cache: 'no-store', redirect: 'error' })
  if (!response.ok) return false
  const html = await response.text()
  return /cost calculator|estimate my glass project/i.test(html)
}

async function checkViewer(request: typeof fetch, signal: AbortSignal) {
  const response = await request(PUBLIC_ENDPOINTS.viewer, { signal, cache: 'no-store', redirect: 'error' })
  await response.body?.cancel()
  return response.status === 200
}

async function checkTracker(request: typeof fetch, signal: AbortSignal) {
  const response = await request(PUBLIC_ENDPOINTS.tracker, {
    method: 'OPTIONS',
    signal,
    cache: 'no-store',
    redirect: 'error',
    headers: {
      origin: 'https://quotes.royalglass.co.nz',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    },
  })
  await response.body?.cancel()
  const origin = response.headers.get('access-control-allow-origin')
  const allowedMethods = response.headers.get('access-control-allow-methods')?.split(',').map((value) => value.trim()) ?? []
  const allowedHeaders = response.headers.get('access-control-allow-headers')?.toLowerCase().split(',').map((value) => value.trim()) ?? []
  return response.status === 204
    && (origin === '*' || origin === 'https://quotes.royalglass.co.nz')
    && (allowedMethods.includes('POST') || allowedMethods.includes('*'))
    && (allowedHeaders.includes('content-type') || allowedHeaders.includes('*'))
}

async function checkStorage(signal: AbortSignal) {
  let storage
  try {
    storage = getStorage()
  } catch {
    throw new R2ConfigurationError('Invalid storage configuration')
  }
  if (!(storage instanceof R2QuoteStorage)) return false
  await storage.checkBucket(signal)
  return true
}

function storageFailureStage(error: unknown) {
  if (error instanceof R2ConfigurationError) return 'r2-config'
  if (typeof error === 'object' && error !== null && '$metadata' in error) {
    const status = (error.$metadata as { httpStatusCode?: number } | undefined)?.httpStatusCode
    if (status === 401 || status === 403) return 'r2-access'
  }
  return 'r2-bucket'
}

export function dependencyChecksAvailable() {
  return process.env.VERCEL_ENV === 'production'
}

export function quoteStorageUsesR2() {
  try {
    return getStorageDriver() === 'r2'
  } catch {
    return true
  }
}

const defaults = { fetch, pricing: readPublishedPricing, storage: checkStorage, database: checkDatabase, write: recordWorkflowEvent }

export async function runDependencyChecks(deps = defaults, selected?: Workflow, results?: Array<{ workflow: Workflow; passed: boolean | null }>) {
  const runId = randomUUID()
  const record = async (
    workflow: 'cost-calculator' | 'cloudflare' | 'neon',
    stage: string,
    check: (signal: AbortSignal) => Promise<boolean | null>,
    failureStage: (error: unknown) => string = () => stage,
  ) => {
    if (selected && selected !== workflow) return
    let evidence
    let reportedStage = stage
    try {
      evidence = await withinCheckBudget(check)
    } catch (error) {
      evidence = false
      reportedStage = failureStage(error)
    }
    results?.push({ workflow, passed: evidence })
    if (evidence !== null) {
      await deps.write({ workflow, stage: reportedStage, outcome: evidence ? 'succeeded' : 'failed', runId })
    }
  }

  await Promise.all([
    record('cost-calculator', 'calculator-page', (signal) => checkPage(deps.fetch, signal)),
    record('cost-calculator', 'pricing-read', async () => {
      const config = (await deps.pricing())?.config
      return Boolean(config && typeof config === 'object' && !Array.isArray(config) && Object.keys(config).length)
    }),
    record('cloudflare', 'viewer-http', (signal) => checkViewer(deps.fetch, signal)),
    record('cloudflare', 'tracker-http', (signal) => checkTracker(deps.fetch, signal)),
    record('cloudflare', 'r2-bucket', async (signal) => await deps.storage(signal) ? true : null, storageFailureStage),
    record('neon', 'neon-query', async () => { await deps.database(); return true }),
  ])
  return runId
}
