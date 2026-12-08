import { timingSafeEqual } from 'node:crypto'
import { checkDatabase } from '@/modules/system-health/database-check'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 10

function status(code: number) {
  return new Response(null, { status: code, headers: { 'Cache-Control': 'no-store' } })
}

export async function GET(request: Request) {
  const secret = process.env.SYSTEM_HEALTH_PROBE_SECRET
  if (!secret || secret.length < 32) return status(404)
  const header = request.headers.get('authorization') ?? ''
  const expected = Buffer.from(`Bearer ${secret}`)
  const supplied = Buffer.from(header)
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return status(401)

  try {
    await checkDatabase()
    return status(200)
  } catch {
    return status(503)
  }
}
