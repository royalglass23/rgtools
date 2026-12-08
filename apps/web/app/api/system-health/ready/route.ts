import { timingSafeEqual } from 'node:crypto'
import { db } from '@/lib/db'
import { sql } from 'drizzle-orm'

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

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const ready = await Promise.race([
      db.execute(sql`select 1`).then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), 3_000) }),
    ])
    return status(ready ? 200 : 503)
  } catch {
    return status(503)
  } finally {
    clearTimeout(timer)
  }
}
