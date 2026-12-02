// Disposable fictional PostgreSQL only. Never reads application .env files.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const web = path.join(root, 'apps/web')
const directory = path.join(root, 'tmp/rg410/database')
const data = path.join(directory, 'pgdata')
const marker = path.join(directory, 'owner.json')
const database = 'rg410_loss_review'
const port = 55450, bridgePort = 55451
const url = `postgresql://rg410@127.0.0.1:${port}/${database}?sslmode=disable`
const pgBin = process.platform === 'win32' ? 'C:/Program Files/PostgreSQL/18/bin' : '/usr/lib/postgresql/18/bin'
const environment = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
function command(name, args, input) {
  const result = spawnSync(path.join(pgBin, name + (process.platform === 'win32' ? '.exe' : '')), args, {
    input, env: environment, encoding: 'utf8', windowsHide: true, timeout: name === 'pg_ctl' ? 330000 : 60000,
    ...(name === 'pg_ctl' ? { stdio: 'ignore' } : {}),
  })
  if (result.error || result.status !== 0) throw new Error(`${name} failed: ${result.error?.message ?? result.stderr}`)
  return result.stdout?.trim() ?? ''
}
function query(sql, target = database) {
  if (![database, 'postgres'].includes(target)) throw new Error('Fixture database is not allowlisted')
  return command('psql', ['-X', '-w', '-h', '127.0.0.1', '-p', String(port), '-U', 'rg410', '-d', target, '-v', 'ON_ERROR_STOP=1', '-A', '-t'], sql)
}
function guard(owner) {
  if (owner.url !== url || !/^[a-f0-9]{64}$/.test(owner.sentinel)) throw new Error('Invalid fixture owner marker')
  const proof = query("SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || inet_server_port() || '|' || sentinel FROM rgtools_e2e.database_sentinel WHERE id=1;")
  if (proof !== `${database}|rg410|127.0.0.1|${port}|${owner.sentinel}`) throw new Error('Refusing fixture mutation: database identity/sentinel mismatch')
}
function sqlGuard(owner) {
  guard(owner)
  return `DO $$ BEGIN IF current_database() <> '${database}' OR current_user <> 'rg410' OR inet_server_addr() <> '127.0.0.1'::inet OR inet_server_port() <> ${port} OR (SELECT sentinel FROM rgtools_e2e.database_sentinel WHERE id=1) IS DISTINCT FROM '${owner.sentinel}' THEN RAISE EXCEPTION 'Unsafe RG410 fixture'; END IF; END $$;\n`
}
function prepare() {
  if (process.env.RG410_TEST_DATABASE_URL && process.env.RG410_TEST_DATABASE_URL !== url) throw new Error('Exact RG410 loopback database URL required')
  mkdirSync(directory, { recursive: true })
  let owner
  if (existsSync(data)) {
    if (!existsSync(marker)) throw new Error('Existing cluster lacks this fixture owner marker')
    owner = JSON.parse(readFileSync(marker, 'utf8'))
    if (owner.url !== url) throw new Error('Unexpected cluster owner')
  } else {
    owner = { url, sentinel: randomBytes(32).toString('hex') }
    writeFileSync(marker, JSON.stringify(owner, null, 2))
    command('initdb', ['-D', data, '-U', 'rg410', '--auth=trust', '--encoding=UTF8', '--locale=C'])
  }
  const status = spawnSync(path.join(pgBin, `pg_ctl${process.platform === 'win32' ? '.exe' : ''}`), ['-D', data, 'status'], { env: environment, windowsHide: true, encoding: 'utf8' })
  if (status.status !== 0) command('pg_ctl', ['-D', data, '-l', path.join(directory, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port}`, '-t', '300', '-w', 'start'])
  if (query('SELECT current_user || \'|\' || host(inet_server_addr()) || \'|\' || inet_server_port();', 'postgres') !== `rg410|127.0.0.1|${port}`) throw new Error('Unexpected fixture server')
  const exists = query(`SELECT datname FROM pg_database WHERE datname='${database}';`, 'postgres')
  if (!exists) {
    query(`CREATE DATABASE ${database};`, 'postgres')
    query(`DO $$ BEGIN IF current_database() <> '${database}' OR current_user <> 'rg410' OR inet_server_addr() <> '127.0.0.1'::inet OR inet_server_port() <> ${port} THEN RAISE EXCEPTION 'Unsafe fixture bootstrap'; END IF; END $$;
      CREATE SCHEMA rgtools_e2e;
      CREATE TABLE rgtools_e2e.database_sentinel(id integer PRIMARY KEY CHECK(id=1),sentinel text NOT NULL);
      INSERT INTO rgtools_e2e.database_sentinel VALUES(1,'${owner.sentinel}');
      CREATE TABLE rgtools_e2e.applied_migrations(tag text PRIMARY KEY);`)
  }
  guard(owner)
  const entries = JSON.parse(readFileSync(path.join(root, 'drizzle/migrations/meta/_journal.json'), 'utf8')).entries
  const applied = new Set(query('SELECT tag FROM rgtools_e2e.applied_migrations;').split(/\r?\n/))
  for (const entry of entries) {
    if (!/^[a-z0-9_]+$/.test(entry.tag)) throw new Error('Invalid migration tag')
    if (!applied.has(entry.tag)) {
      query(`BEGIN;\n${sqlGuard(owner)}${readFileSync(path.join(root, 'drizzle/migrations', `${entry.tag}.sql`), 'utf8')}\nINSERT INTO rgtools_e2e.applied_migrations VALUES('${entry.tag}');\nCOMMIT;`)
    }
  }
  console.log(`Verified owned RG410 loopback database; ${entries.length} migrations applied.`)
  return owner
}
function stop() {
  if (!existsSync(marker) || !existsSync(data)) return
  const owner = JSON.parse(readFileSync(marker, 'utf8'))
  guard(owner)
  command('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'])
}
async function run(owner, mode) {
  const { WebSocketServer, createWebSocketStream } = createRequire(path.join(root, 'packages/db/package.json'))('ws')
  const server = http.createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', ws => {
    const socket = net.connect(port, '127.0.0.1'), stream = createWebSocketStream(ws)
    socket.on('error', () => stream.destroy()); stream.on('error', () => socket.destroy())
    socket.pipe(stream).pipe(socket)
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(bridgePort, '127.0.0.1', resolve) })
  const childEnv = { ...environment, __NEXT_PROCESSED_ENV: 'true', NEXT_TELEMETRY_DISABLED: '1', WS_NO_BUFFER_UTIL: '1', WS_NO_UTF_8_VALIDATE: '1', DATABASE_URL: url, DATABASE_WS_PROXY: `127.0.0.1:${bridgePort}`, RG410_TEST_DATABASE_URL: url, RG410_TEST_DATABASE_SENTINEL: owner.sentinel, AUTH_SECRET: randomBytes(32).toString('hex'), AUTH_URL: 'http://127.0.0.1:3060', AUTH_TRUST_HOST: 'true', KANBAN_PUBLISH_SECRET: randomBytes(32).toString('hex'), KANBAN_BOT_WEBHOOK_SECRET: randomBytes(32).toString('hex') }
  const args = mode === 'build'
    ? ['node_modules/next/dist/bin/next', 'build', '--webpack']
    : ['http', 'http-kanban', 'http-ops'].includes(mode)
      ? [path.join(root, 'node_modules/tsx/dist/cli.mjs'), mode === 'http-ops' ? 'tests/fixtures/ops-dashboard-http.ts' : mode === 'http-kanban' ? 'tests/fixtures/board6-publication-http.ts' : 'tests/fixtures/loss-review-http.ts']
    : ['../../node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.loss-review.config.ts', '--maxWorkers=1']
  try {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, { cwd: web, env: childEnv, windowsHide: true, stdio: 'inherit' })
      child.once('error', reject); child.once('exit', resolve)
    })
    if (code !== 0) throw new Error(`RG410 ${mode} failed with exit ${code}`)
  } finally {
    for (const ws of wss.clients) ws.terminate()
    wss.close(); await new Promise(resolve => server.close(resolve))
  }
}
const mode = process.argv[2]
if (mode === 'stop') stop()
else if (['prepare', 'test', 'build', 'http', 'http-kanban', 'http-ops'].includes(mode)) {
  const owner = prepare()
  if (mode !== 'prepare') {
    try { await run(owner, mode) } finally { stop() }
  }
} else throw new Error('Usage: node apps/web/tests/fixtures/loss-review-database.mjs prepare|test|build|http|http-kanban|http-ops|stop')
