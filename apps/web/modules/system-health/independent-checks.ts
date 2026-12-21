import { checkDatabase, withinCheckBudget } from './database-check'
import { readPublishedPricing } from '@/modules/lead-intake/calculator/published-pricing'
import { getStorage } from '@/lib/storage'
import { R2QuoteStorage } from '@/lib/storage/r2'

export const INDEPENDENT_CHECK_IDS = ['rgtools', 'servicem8-launch', 'readiness', 'calculator', 'pricing', 'viewer', 'tracker', 'r2', 'neon'] as const
export type IndependentCheckId = typeof INDEPENDENT_CHECK_IDS[number]
export function isIndependentCheckId(value: unknown): value is IndependentCheckId {
  return typeof value === 'string' && INDEPENDENT_CHECK_IDS.includes(value as IndependentCheckId)
}

const defaults = { fetch, database: checkDatabase, pricing: readPublishedPricing, storage: getStorage }

export async function runIndependentCheck(id: IndependentCheckId, deps = defaults): Promise<{ result: 'healthy' | 'failing' | 'unverified'; detail: string }> {
  try {
    const passed = await withinCheckBudget(async (signal): Promise<boolean | null> => {
      const request = (url: string, init: RequestInit = {}) => deps.fetch(url, { ...init, signal, cache: 'no-store', redirect: 'error' })
      const status = async (url: string) => {
        const response = await request(url)
        await response.body?.cancel()
        return response.status === 200
      }
      switch (id) {
        case 'rgtools': return status('https://www.rgtools.co.nz/login')
        case 'readiness': await deps.database(); return true
        // The independent monitor uses a separate least-privilege Neon credential.
        case 'neon': return null
        case 'pricing': {
          const config = (await deps.pricing())?.config
          return Boolean(config && typeof config === 'object' && !Array.isArray(config) && Object.keys(config).length)
        }
        case 'r2': {
          const storage = deps.storage()
          if (!(storage instanceof R2QuoteStorage)) return null
          await storage.checkBucket(signal)
          return true
        }
        case 'viewer': return status('https://quotes.royalglass.co.nz/privacy')
        case 'calculator': {
          const response = await request('https://royalglass.co.nz/')
          return response.ok && /cost calculator|estimate my glass project/i.test(await response.text())
        }
        case 'tracker': {
          const response = await request('https://track.royalglass.co.nz/track', {
            method: 'OPTIONS', headers: { origin: 'https://quotes.royalglass.co.nz', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
          })
          await response.body?.cancel()
          const tokens = (key: string) => (response.headers.get(key) ?? '').toLowerCase().split(',').map((part) => part.trim())
          return response.status === 204 && ['*', 'https://quotes.royalglass.co.nz'].includes(response.headers.get('access-control-allow-origin') ?? '')
            && tokens('access-control-allow-methods').some((part) => ['post', '*'].includes(part))
            && tokens('access-control-allow-headers').some((part) => ['content-type', '*'].includes(part))
        }
        case 'servicem8-launch': {
          const response = await request('https://www.rgtools.co.nz/api/ops-dashboard/manifest')
          if (!response.ok) { await response.body?.cancel(); return false }
          const manifest = await response.json()
          if (!Array.isArray(manifest?.menuItems) || !manifest.menuItems.some((item: { type?: string; event?: string }) => item?.type === 'addon' && item.event === 'ops_dashboard_menu')) return false
          const callback = await request('https://www.rgtools.co.nz/api/ops-dashboard/events', { method: 'OPTIONS' })
          await callback.body?.cancel()
          return callback.ok && (callback.headers.get('allow') ?? '').split(',').map((part) => part.trim()).includes('POST')
        }
      }
    })
    const detail = id === 'neon' ? 'Independent Neon credentials are held by the scheduled monitor; use the Neon system check for the app connection.'
      : passed === null ? 'R2 storage is not in use.'
        : id === 'servicem8-launch' ? 'Manifest and callback preflight only; signed staff launch needs a real workflow test.'
          : id === 'readiness' ? 'Application database readiness; independent monitor access is checked on its schedule.'
            : 'Read-only probe completed.'
    return { result: passed === null ? 'unverified' : passed ? 'healthy' : 'failing', detail }
  } catch {
    return { result: 'failing', detail: 'Read-only probe failed or timed out.' }
  }
}
