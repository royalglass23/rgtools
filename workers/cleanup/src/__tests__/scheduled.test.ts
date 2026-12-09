import { describe, expect, it, vi } from 'vitest'

import worker, { type Env } from '../index'

const { sql } = vi.hoisted(() => ({
  sql: vi.fn<[TemplateStringsArray, ...unknown[]], Promise<unknown[]>>(),
}))
vi.mock('@neondatabase/serverless', () => ({ neon: () => sql }))

describe('scheduled quote cleanup', () => {
  it('deletes a captured expired PDF but only archives that same version if it is still expired', async () => {
    const oldKey = 'quotes/old.pdf'
    sql.mockResolvedValue([]).mockResolvedValueOnce([{ id: 'quote-1', pdf_storage_key: oldKey }])
    const deleteObject = vi.fn().mockResolvedValue(undefined)
    const env = { DATABASE_URL: 'local-test', QUOTES_BUCKET: { delete: deleteObject } } as unknown as Env

    await worker.scheduled({} as ScheduledEvent, env)

    expect(deleteObject).toHaveBeenCalledWith(oldKey)
    const statement = sql.mock.calls.find(([parts]) => parts.join('').includes('SET pdf_storage_key = NULL'))
    expect(statement?.[0].join('?')).toContain('WHERE id = ? AND pdf_storage_key = ?')
    expect(statement?.[0].join('?')).toContain('AND expires_at < NOW() AND archived_at IS NULL')
    expect(statement?.slice(1)).toEqual(['quote-1', oldKey])
  })
})
