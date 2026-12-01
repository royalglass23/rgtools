'use server'

import { revalidatePath } from 'next/cache'
import { LossReviewError, type SaveDecisionInput } from './domain'
import { requireLossReviewUser } from './permissions'
import { saveLossReviewDecision } from './repository'

export async function saveLossReviewAction(input: SaveDecisionInput): Promise<
  { ok: true; revision: number } | { ok: false; error: string }
> {
  try {
    const user = await requireLossReviewUser()
    const result = await saveLossReviewDecision(input, { id: user.id, name: user.username })
    revalidatePath('/dashboard/loss-review')
    revalidatePath(`/dashboard/loss-review/${input.jobUuid}`)
    return { ok: true, revision: result.decision.revision }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof LossReviewError ? error.message : 'The decision could not be saved. Your draft has been kept. Please try again.',
    }
  }
}
