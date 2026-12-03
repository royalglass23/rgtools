import { timingSafeEqual } from 'node:crypto'
import { UUID } from '@/modules/loss-review/domain'
import { readBoard6StaffDecisions } from '@/modules/loss-review/repository'

export const runtime = 'nodejs'
export const maxDuration = 30
const limit = 200_000 // 5,000 UUIDs plus JSON framing
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export async function POST(request: Request) {
  const secret = process.env.KANBAN_LOSS_REVIEW_READ_SECRET
  if (!secret || secret.length < 32 || secret === process.env.KANBAN_PUBLISH_SECRET || secret === process.env.KANBAN_BOT_WEBHOOK_SECRET) {
    return json(503, { error: 'Kanban decision reads are not configured.' })
  }
  const supplied = Buffer.from(request.headers.get('authorization') ?? ''), expected = Buffer.from(`Bearer ${secret}`)
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return json(401, { error: 'Unauthorized decision reader.' })
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return json(415, { error: 'JSON is required.' })
  const reader = request.body?.getReader()
  if (!reader) return json(400, { error: 'A decision request is required.' })
  let jobUuids: string[], publicationId: string
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) return json(413, { error: 'Decision request exceeds its supported size.' })
      chunks.push(value)
    }
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    if (!input || Object.keys(input).length !== 3 || input.schemaVersion !== 1 || typeof input.publicationId !== 'string' || !UUID.test(input.publicationId) ||
      !Array.isArray(input.jobUuids) || input.jobUuids.length > 5000 ||
      input.jobUuids.some((id: unknown) => typeof id !== 'string' || !UUID.test(id))) throw new Error('Invalid request')
    jobUuids = input.jobUuids.map((id: string) => id.toLowerCase())
    publicationId = input.publicationId.toLowerCase()
    if (new Set(jobUuids).size !== jobUuids.length) throw new Error('Duplicate identity')
  } catch {
    return json(400, { error: 'Invalid versioned decision request.' })
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  try {
    const cases = await readBoard6StaffDecisions(jobUuids, publicationId)
    return cases ? json(200, { schemaVersion: 1, cases }) : json(409, { error: 'The source publication is no longer current.' })
  } catch {
    return json(503, { error: 'Saved decisions are temporarily unavailable.' })
  }
}
