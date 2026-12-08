import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'

export async function withinCheckBudget<T>(check: (signal: AbortSignal) => Promise<T>, milliseconds = 3_000): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      check(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error('Health check timed out'))
        }, milliseconds)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export async function checkDatabase() {
  await withinCheckBudget(async () => { await db.execute(sql`select 1`) })
}
