'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

export function LossReviewSourceRefresh({ publicationId, hasDraft = false, readVersion }: {
  publicationId: string | null;
  hasDraft?: boolean;
  readVersion: () => Promise<string | null>;
}) {
  const { refresh } = useRouter()
  const [observed, setObserved] = useState<{ base: string | null; version: string | null } | null>(null)
  const changed = observed?.base === publicationId && observed.version !== publicationId

  useEffect(() => {
    let active = true
    let checking = false
    async function check() {
      if (!active || checking || document.visibilityState !== 'visible') return
      checking = true
      try {
        const version = await readVersion()
        if (active) setObserved({ base: publicationId, version })
      } catch {
        // Keep the current review available and retry at the next visible check.
      } finally { checking = false }
    }
    const interval = window.setInterval(check, 30_000)
    document.addEventListener('visibilitychange', check)
    return () => {
      active = false
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', check)
    }
  }, [publicationId, readVersion])

  useEffect(() => {
    if (changed && !hasDraft && document.visibilityState === 'visible') refresh()
  }, [changed, observed, hasDraft, refresh])

  if (!changed) return null
  return <p role="status">{hasDraft
    ? 'Updated Kanban Board 6 data is available. Your review draft is retained; save or cancel it before the view updates.'
    : 'Loading the latest Kanban Board 6 publication…'}</p>
}
