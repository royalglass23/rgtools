import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateFixtureMigrations } from './kanban-migration-contract.mjs'

const journal = () => JSON.parse(readFileSync(new URL('../../../../drizzle/migrations/meta/_journal.json', import.meta.url), 'utf8')).entries

test('the reviewed Loss Review candidate migrations are accepted by the fixture', () => {
  assert.doesNotThrow(() => validateFixtureMigrations(journal()))
})

test('a stale or unreviewed future migration set fails closed', () => {
  assert.throws(() => validateFixtureMigrations(journal().slice(0, 74)))
  assert.throws(() => validateFixtureMigrations([...journal(), { idx: 76, tag: '0076_unreviewed' }]))
})

test('missing, duplicated or reordered migration indices fail closed', () => {
  for (const change of [
    entries => { entries[40].idx = 41 },
    entries => { entries[75].idx = 74 },
    entries => { [entries[20], entries[21]] = [entries[21], entries[20]] },
  ]) {
    const entries = journal()
    change(entries)
    assert.throws(() => validateFixtureMigrations(entries))
  }
})

test('unreviewed migration tags cannot reuse an approved index', () => {
  for (const tag of ['0075_unreviewed', '../unreviewed']) {
    const entries = journal()
    entries[75].tag = tag
    assert.throws(() => validateFixtureMigrations(entries))
  }
})
