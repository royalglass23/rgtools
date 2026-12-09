import type { ServiceM8FetchRequest } from '@/lib/servicem8/client'

export async function deliverQuoteDiaryNote(
  entry: { id: string; jobUuid: string; note: string },
  request: ServiceM8FetchRequest,
): Promise<void> {
  const path = `/dbonote/${entry.id}.json`

  async function existingNote(): Promise<boolean> {
    const response = await request(path)
    if (response.status === 404) return false
    if (!response.ok) throw new Error(`ServiceM8 note lookup failed (${response.status}).`)
    const note = await response.json() as { uuid?: string; related_object?: string; related_object_uuid?: string }
    if (note.uuid?.toLowerCase() !== entry.id.toLowerCase() || note.related_object?.toLowerCase() !== 'job' ||
        note.related_object_uuid?.toLowerCase() !== entry.jobUuid.toLowerCase()) {
      throw new Error('ServiceM8 returned a quote note for an unexpected record.')
    }
    return true
  }

  // A prior POST may have succeeded before the caller received a response.
  // A fixed record UUID also protects against a delayed POST racing a retry.
  if (await existingNote()) return
  const response = await request('/note.json', {
    method: 'POST',
    body: JSON.stringify({ uuid: entry.id, related_object: 'job', related_object_uuid: entry.jobUuid, note: entry.note }),
  })
  if (response.ok && response.headers?.get('x-record-uuid')?.toLowerCase() === entry.id.toLowerCase()) return
  if (await existingNote()) return
  throw new Error(`ServiceM8 did not confirm the quote note (${response.status}).`)
}
