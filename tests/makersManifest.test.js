import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createScheduledCleanupToken } from '../cloud-functions/api/_scheduledCleanupAuth.js'
import { buildMakersManifest } from '../scripts/build-makers-manifest.mjs'
import { readAppliedPostgresMigrations } from '../scripts/postgres-migration-history.mjs'

const repository = fileURLToPath(new URL('../', import.meta.url))
const nativeSchedule = {
  name: 'passkey-challenge-cleanup', cron: '0 3 * * *', timezone: 'Asia/Shanghai',
  path: '/api/maintenance/challenges', method: 'POST'
}
const publicConfig = {
  buildCommand: 'npm run build:makers', outputDirectory: 'dist', nodeVersion: '22', framework: 'vite',
  schedules: [nativeSchedule]
}
const secret = () => randomBytes(32).toString('base64url')

function write(root, name, value) {
  const filename = path.join(root, name)
  mkdirSync(path.dirname(filename), { recursive: true })
  writeFileSync(filename, value)
}

function fixture(t, { actualFunctions = false, config = publicConfig } = {}) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'open-kounter-manifest-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  write(cwd, 'edgeone.json', `${JSON.stringify(config, null, 2)}\n`)
  write(cwd, 'dist/index.html', '<!doctype html><title>Open Kounter</title>')
  write(cwd, 'dist/favicon.png', 'fixture favicon')
  write(cwd, 'dist/assets/app.js', 'console.info("app")')
  if (actualFunctions) {
    cpSync(path.join(repository, 'cloud-functions'), path.join(cwd, 'cloud-functions'), { recursive: true })
    cpSync(path.join(repository, 'edge-functions'), path.join(cwd, 'edge-functions'), { recursive: true })
  } else {
    write(cwd, 'cloud-functions/api/maintenance/challenges.js', 'export async function onRequest() {}')
    write(cwd, 'cloud-functions/api/auth.js', 'export async function onRequest() {}\nexport default { onRequest }')
    write(cwd, 'edge-functions/legacy-api/migrate.js', 'export async function onRequest() {}')
  }
  const logs = []
  return {
    cwd, logs,
    build: (env, appliedMigrations) => buildMakersManifest({ cwd, env, appliedMigrations, log: message => logs.push(message) }),
    manifest: () => JSON.parse(readFileSync(path.join(cwd, '.edgeone/routes.json'), 'utf8')),
    config: () => readFileSync(path.join(cwd, 'edgeone.json'), 'utf8')
  }
}

function files(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const filename = path.join(root, entry.name)
    return entry.isDirectory() ? files(filename) : [filename]
  })
}

test('all current function endpoints are registered; helper modules and static assets remain separate', t => {
  const app = fixture(t, { actualFunctions: true })
  const result = app.build({ OPEN_KOUNTER_CLEANUP_SECRET: secret() })
  const { routes, schedules } = app.manifest()
  const expectedCloud = [
    '/api/auth', '/api/counter', '/api/init', '/api/passkey', '/api/oidc/login',
    '/api/oidc/callback', '/api/oidc/status', '/api/maintenance/challenges', '/api/maintenance/storage'
  ]
  assert.equal(result.routeCount, expectedCloud.length + 1)
  assert.equal(result.scheduleCount, 1)
  assert.equal(schedules[0].path, '/api/maintenance/challenges')
  for (const endpoint of expectedCloud) {
    const matching = routes.filter(route => route['server-name'] === 'api-node' && new RegExp(route.src).test(endpoint))
    assert.equal(matching.length, 1, endpoint)
    assert.ok(matching[0].methods.includes('POST'))
    assert.ok(new RegExp(matching[0].src).test(`${endpoint}/`))
  }
  const edge = routes.find(route => route['server-name'] === 'edge')
  assert.ok(new RegExp(edge.src).test('/legacy-api/migrate'))
  assert.ok(!new RegExp(edge.src).test('/legacy-api/migrate/extra'))
  assert.deepEqual(routes[0], { handle: 'filesystem' })
  assert.deepEqual(routes.at(-1), { src: '/.*', dest: '/index.html', 'server-name': 'file' })
  const functions = routes.filter(route => ['edge', 'api-node'].includes(route['server-name']))
  for (const asset of ['/favicon.png', '/assets/app.js', '/api/_blobStore', '/api/_scheduledCleanupAuth']) {
    assert.equal(functions.some(route => new RegExp(route.src).test(asset)), false)
  }
  assert.ok(new RegExp(routes.at(-1).src).test('/some-client-page'))
})

test('only the scoped proof enters a private 0600 manifest; config, assets, and logs contain no credentials', t => {
  const app = fixture(t)
  const cleanupSecret = secret()
  const proof = createScheduledCleanupToken(cleanupSecret)
  const configBefore = app.config()
  const result = app.build({ OPEN_KOUNTER_CLEANUP_SECRET: cleanupSecret })
  assert.equal(app.config(), configBefore)
  assert.deepEqual(JSON.parse(configBefore).schedules, [nativeSchedule])
  assert.equal(Object.hasOwn(JSON.parse(configBefore).schedules[0], 'payload'), false)
  assert.equal(statSync(result.manifestPath).mode & 0o777, 0o600)
  assert.deepEqual(app.manifest().schedules, [{ ...nativeSchedule, payload: { cleanupToken: proof } }])
  for (const filename of files(app.cwd)) {
    const contents = readFileSync(filename, 'utf8')
    assert.equal(contents.includes(cleanupSecret), false)
    assert.equal(contents.includes(proof), filename === result.manifestPath)
  }
  assert.equal(app.logs.join('\n').includes(proof), false)
  assert.equal(app.logs.join('\n').includes(cleanupSecret), false)
  assert.deepEqual(readdirSync(path.join(app.cwd, '.edgeone')), ['routes.json'])
})

test('a missing or empty secret replaces stale schedules and rotating the secret changes only its proof', t => {
  const app = fixture(t)
  const firstSecret = secret()
  app.build({ OPEN_KOUNTER_CLEANUP_SECRET: firstSecret })
  const first = app.manifest()
  const secondSecret = secret()
  app.build({ OPEN_KOUNTER_CLEANUP_SECRET: secondSecret })
  const second = app.manifest()
  assert.notEqual(first.schedules[0].payload.cleanupToken, second.schedules[0].payload.cleanupToken)
  assert.deepEqual(first.routes, second.routes)
  assert.equal(second.schedules[0].payload.cleanupToken, createScheduledCleanupToken(secondSecret))
  assert.equal(readFileSync(path.join(app.cwd, '.edgeone/routes.json'), 'utf8').includes(first.schedules[0].payload.cleanupToken), false)
  app.build({})
  assert.deepEqual(app.manifest().schedules, [])
  assert.match(app.logs.at(-1), /not configured.*disabled/)
  app.build({ OPEN_KOUNTER_CLEANUP_SECRET: secondSecret })
  app.build({ OPEN_KOUNTER_CLEANUP_SECRET: '' })
  assert.deepEqual(app.manifest().schedules, [])
  assert.equal(statSync(path.join(app.cwd, '.edgeone/routes.json')).mode & 0o777, 0o600)
})

test('a short nonempty secret fails closed without publishing a manifest or logging its value', t => {
  const app = fixture(t)
  const shortSecret = randomBytes(8).toString('hex')
  assert.throws(() => app.build({ OPEN_KOUNTER_CLEANUP_SECRET: shortSecret }), error =>
    /at least 32/.test(error.message) && !error.message.includes(shortSecret))
  assert.equal(existsSync(path.join(app.cwd, '.edgeone/routes.json')), false)
  assert.deepEqual(app.logs, [])
})

test('static index and method-specific handlers are recognized without executing source modules', t => {
  const app = fixture(t)
  write(app.cwd, 'cloud-functions/api/read/index.js', 'throw new Error("must not execute"); export const onRequestGet = () => new Response()')
  write(app.cwd, 'cloud-functions/api/helper.js', 'export const text = "export async function onRequest() {}"')
  write(app.cwd, 'cloud-functions/api/_private.js', 'export async function onRequest() {}')
  app.build({})
  const route = app.manifest().routes.find(item => item.src === '^/api/read/?$')
  assert.deepEqual(route.methods, ['GET'])
  assert.equal(app.manifest().routes.some(item => /helper|_private/.test(item.src ?? '')), false)
})

test('unsupported routing configuration is rejected instead of silently discarded', async t => {
  for (const key of ['headers', 'redirects', 'rewrites']) {
    await t.test(key, child => {
      const app = fixture(child, { config: { ...publicConfig, [key]: [{ source: '/example' }] } })
      assert.throws(() => app.build({}), new RegExp(`Custom ${key}`))
    })
  }
  const app = fixture(t, { config: { ...publicConfig, trailingSlash: true } })
  assert.throws(() => app.build({}), /Unsupported edgeone.json field/)
})

test('unsupported function modes and duplicate paths fail explicitly', async t => {
  for (const [name, filename, contents, expected] of [
    ['dynamic route', 'cloud-functions/api/[id].js', 'export function onRequest() {}', /dynamic/],
    ['other runtime', 'cloud-functions/api/example.ts', 'export function onRequest() {}', /runtime/],
    ['framework export', 'cloud-functions/api/example.js', 'const app = {}; export default app', /framework/],
    ['handler re-export', 'cloud-functions/api/example.js', 'export { onRequest } from "./auth.js"', /re-export/],
    ['duplicate index', 'cloud-functions/api/auth/index.js', 'export function onRequest() {}', /Duplicate/],
    ['middleware', 'middleware.js', 'export default {}', /Middleware/]
  ]) {
    await t.test(name, child => {
      const app = fixture(child)
      write(app.cwd, filename, contents)
      assert.throws(() => app.build({}), expected)
    })
  }
})

test('public schedules cannot carry a credential or target an unrelated endpoint', async t => {
  for (const update of [{ payload: { cleanupToken: secret() } }, { path: '/api/auth' }, { cron: '* * * * *' }, { timezone: 'invalid-zone' }]) {
    await t.test(Object.keys(update)[0], child => {
      const app = fixture(child, { config: { ...publicConfig, schedules: [{ ...nativeSchedule, ...update }] } })
      assert.throws(() => app.build({ OPEN_KOUNTER_CLEANUP_SECRET: secret() }), /schedule|timezone/)
    })
  }
})

test('the private manifest directory cannot redirect writes into public assets', t => {
  const app = fixture(t)
  symlinkSync(path.join(app.cwd, 'dist'), path.join(app.cwd, '.edgeone'), 'dir')
  assert.throws(() => app.build({ OPEN_KOUNTER_CLEANUP_SECRET: secret() }), /symlink/)
  assert.equal(existsSync(path.join(app.cwd, 'dist/routes.json')), false)
})

const postgresConfig = { ...publicConfig, integrations: { postgres: { migrations: '.edgeone/postgres' } } }
const postgresEnv = { OPEN_KOUNTER_STORAGE: 'postgresql' }

function migrationRecord(name, contents) {
  return { name, sha256: createHash('sha256').update(contents).digest('hex') }
}

function assertMigrationPackage(filename, contents) {
  const source = Buffer.from(contents)
  const packaged = readFileSync(filename)
  assert.deepEqual(packaged.subarray(0, source.length), source)
  const receipt = packaged.subarray(source.length).toString('utf8').trim().replace(/\s+/g, ' ')
  const row = migrationRecord(path.basename(filename), source)
  assert.match(receipt, /^INSERT INTO public\.open_kounter_schema_migrations\s*\(name,\s*sha256\)\s*VALUES\s*\(/i)
  assert.ok(receipt.includes(`'${row.name}'`) && receipt.includes(`'${row.sha256}'`))
}

test('Blob builds package only the directory marker and do not require valid PostgreSQL migrations', t => {
  const app = fixture(t, { config: postgresConfig })
  const upload = path.join(app.cwd, '.edgeone/postgres')
  for (const setting of [undefined, '', '   ', 'blob', ' Blob ']) {
    const env = setting === undefined ? {} : { OPEN_KOUNTER_STORAGE: setting }
    const result = app.build(env)
    assert.equal(result.migrationCount, 0)
    assert.deepEqual(readdirSync(upload), ['blob.txt'])
    assert.ok(statSync(path.join(upload, 'blob.txt')).isFile())
    // The first build has no source directory. Later builds find invalid SQL if they try to read it.
    write(app.cwd, 'db/migrations/invalid.sql', 'BEGIN;')
  }
  const assets = files(path.join(app.cwd, 'dist'))
  assert.equal(assets.some(filename => filename.endsWith('.sql') || path.basename(filename) === 'blob.txt'), false)
})

test('each private migration preserves its source bytes and records their checksum', t => {
  const config = JSON.parse(readFileSync(path.join(repository, 'edgeone.json'), 'utf8'))
  assert.deepEqual(config.integrations, postgresConfig.integrations)
  const app = fixture(t, { config })
  const source = path.join(app.cwd, 'db/migrations')
  cpSync(path.join(repository, 'db/migrations'), source, { recursive: true })
  const result = app.build(postgresEnv)
  const upload = path.join(app.cwd, config.integrations.postgres.migrations)
  const names = readdirSync(source).sort()
  assert.ok(names.length > 0)
  assert.equal(result.migrationCount, names.length)
  assert.deepEqual(readdirSync(upload).sort(), names)
  for (const name of names) {
    const file = path.join(upload, name)
    assertMigrationPackage(file, readFileSync(path.join(source, name)))
    assert.equal(statSync(file).mode & 0o777, 0o600)
  }
  assert.equal(files(path.join(app.cwd, 'dist')).some(filename => filename.endsWith('.sql')), false)
})

test('rebuilds remove retired SQL and copy native DDL, function bodies and literals unmodified', t => {
  const app = fixture(t, { config: postgresConfig })
  const source = path.join(app.cwd, 'db/migrations')
  const upload = path.join(app.cwd, '.edgeone/postgres')
  write(source, '001-first.sql', 'CREATE TABLE IF NOT EXISTS test (id bigint PRIMARY KEY);')
  app.build(postgresEnv)
  assert.deepEqual(readdirSync(upload), ['001-first.sql'])
  assert.equal(app.build({ OPEN_KOUNTER_STORAGE: 'blob' }).migrationCount, 0)
  assert.deepEqual(readdirSync(upload), ['blob.txt'])
  const sql = "/* outer /* COMMIT; */ comment */\r\nDO $proc$ BEGIN\n  PERFORM ';COPY t';\nEND; $proc$;\r\n"
  write(source, '002-second.sql', sql)
  write(upload, 'baseline-009.txt', 'from previous packager')
  rmSync(path.join(source, '001-first.sql'))
  app.build(postgresEnv)
  assert.deepEqual(readdirSync(upload), ['002-second.sql'])
  assertMigrationPackage(path.join(upload, '002-second.sql'), sql)
  assert.equal(files(path.join(app.cwd, 'dist')).some(filename => filename.endsWith('.sql')), false)
})

test('an invalid storage mode fails before replacing the prior upload', t => {
  const app = fixture(t, { config: postgresConfig })
  write(app.cwd, 'db/migrations/001-example.sql', 'SELECT 1;')
  app.build(postgresEnv)
  write(app.cwd, 'db/migrations/001-example.sql', 'SELECT 2;')
  assert.throws(() => app.build({ OPEN_KOUNTER_STORAGE: 'unknown' }), /OPEN_KOUNTER_STORAGE/)
  assert.deepEqual(readdirSync(path.join(app.cwd, '.edgeone/postgres')), ['001-example.sql'])
  assertMigrationPackage(path.join(app.cwd, '.edgeone/postgres/001-example.sql'), 'SELECT 1;')
})

test('only the pending suffix of the migration history is packaged', t => {
  const app = fixture(t, { config: postgresConfig })
  const source = path.join(app.cwd, 'db/migrations')
  const upload = path.join(app.cwd, '.edgeone/postgres')
  const history = ['001-first.sql', '002-second.sql', '003-third.sql'].map((name, i) => {
    const contents = `SELECT ${i + 1};\r\n`
    write(source, name, contents)
    return migrationRecord(name, contents)
  })
  assert.equal(app.build(postgresEnv, history.slice(0, 1)).migrationCount, 2)
  assert.deepEqual(readdirSync(upload).sort(), ['002-second.sql', '003-third.sql'])
  assert.equal(app.build(postgresEnv, history).migrationCount, 0)
  const complete = readdirSync(upload)
  assert.deepEqual(complete, ['current.txt'])

  for (const invalid of [
    [history[1]],
    [history[0], history[2]],
    [history[0], history[0]],
    [history[0], { ...history[1], name: '002-retired.sql' }],
    [history[0], { ...history[1], sha256: '0'.repeat(64) }]
  ]) {
    assert.throws(() => app.build(postgresEnv, invalid))
    assert.deepEqual(readdirSync(upload), complete)
  }
  write(source, '001-first.sql', 'SELECT 1;\n')
  assert.throws(() => app.build(postgresEnv, history))
  rmSync(path.join(source, '001-first.sql'))
  assert.throws(() => app.build(postgresEnv, history))
  assert.deepEqual(readdirSync(upload), complete)
})

test('receipt generation requires an unambiguous migration sequence and safe SQL filenames', t => {
  const app = fixture(t, { config: postgresConfig })
  const source = path.join(app.cwd, 'db/migrations')
  write(source, '001-first.sql', 'SELECT 1;')
  for (const name of ["002-can't.sql", '002-two words.sql', '001-other.sql']) {
    write(source, name, 'SELECT 2;')
    assert.throws(() => app.build(postgresEnv))
    assert.equal(existsSync(path.join(app.cwd, '.edgeone/postgres')), false)
    rmSync(path.join(source, name))
  }
})

test('the history reader issues a read-only request and accepts a complete result or a missing ledger', async () => {
  const env = { ...postgresEnv, MY_PG_URL: 'https://makers-1234abcd.ap-guangzhou.pg.edgeone.site/rest/v1', MY_PG_SECRET_KEY: secret() }
  const rows = [migrationRecord('001-first.sql', 'SELECT 1;')]
  const read = response => readAppliedPostgresMigrations(env, async (url, init) => {
    const request = new Request(url, init)
    assert.equal(request.method, 'GET')
    assert.equal(request.redirect, 'error')
    assert.equal(request.headers.get('apikey'), env.MY_PG_SECRET_KEY)
    assert.equal(request.headers.get('authorization'), 'Bearer ' + env.MY_PG_SECRET_KEY)
    assert.equal(request.headers.get('prefer'), 'count=exact')
    assert.equal(request.headers.has('range'), false)
    assert.equal(request.headers.has('range-unit'), false)
    const target = new URL(url)
    assert.equal(target.origin + target.pathname, env.MY_PG_URL + '/open_kounter_schema_migrations')
    assert.equal(target.searchParams.get('select'), 'name,sha256')
    assert.equal(target.searchParams.get('order'), 'name.asc')
    assert.equal(target.searchParams.get('limit'), '200')
    return response
  })
  assert.deepEqual(await read(Response.json(rows, { headers: { 'Content-Range': '0-0/1' } })), rows)
  assert.deepEqual(await read(Response.json([], { headers: { 'Content-Range': '*/0' } })), [])
  for (const [code, message] of [
    ['42P01', 'relation "public.open_kounter_schema_migrations" does not exist'],
    ['PGRST205', "Could not find the table 'public.open_kounter_schema_migrations' in the schema cache"]
  ]) {
    assert.deepEqual(await read(Response.json({ code, message }, { status: 404 })), [])
  }
  const noFetch = () => assert.fail('unexpected network call')
  assert.deepEqual(await readAppliedPostgresMigrations({ ...env, OPEN_KOUNTER_STORAGE: 'blob' }, noFetch), [])
  assert.deepEqual(await readAppliedPostgresMigrations(postgresEnv, noFetch), [])
  await assert.rejects(readAppliedPostgresMigrations({ ...postgresEnv, MY_PG_URL: env.MY_PG_URL }, noFetch))
})

test('permission, transport and response errors cannot be mistaken for a new database', async () => {
  const env = { ...postgresEnv, MY_PG_URL: 'https://makers-1234abcd.ap-guangzhou.pg.edgeone.site/rest/v1', MY_PG_SECRET_KEY: secret() }
  for (const response of [
    new Response('Not found', { status: 404 }),
    Response.json({ code: '42501' }, { status: 404 }),
    Response.json({ code: '42P01', message: 'relation "public.unrelated" does not exist' }, { status: 404 }),
    Response.json({ code: '42P01' }, { status: 403 }),
    Response.json({ code: '42P01' }, { status: 500 }),
    Response.json({ rows: [] }, { headers: { 'Content-Range': '0-0/1' } }),
    new Response('not JSON', { headers: { 'Content-Range': '*/0' } })
  ]) {
    await assert.rejects(readAppliedPostgresMigrations(env, async () => response))
  }
  await assert.rejects(readAppliedPostgresMigrations(env, async () => { throw new Error('offline') }))
})

test('the history reader follows the last filename through short or uncounted pages', async () => {
  const env = { ...postgresEnv, MY_PG_URL: 'https://makers-1234abcd.ap-guangzhou.pg.edgeone.site/rest/v1', MY_PG_SECRET_KEY: secret() }
  const first = migrationRecord('001-first.sql', 'SELECT 1;')
  const second = migrationRecord('002-second.sql', 'SELECT 2;')
  for (const headers of [{}, { 'Content-Range': '0-0/2' }]) {
    const calls = []
    const rows = await readAppliedPostgresMigrations(env, async url => {
      const after = new URL(url).searchParams.get('name')
      calls.push(after)
      assert.ok(calls.length <= 3, 'reader did not reach the end of the ledger')
      if (after === null) return Response.json([first], { headers })
      if (after === 'gt.' + first.name) return Response.json([second])
      assert.equal(after, 'gt.' + second.name)
      return Response.json([])
    })
    assert.deepEqual(rows, [first, second])
    assert.deepEqual(calls.slice(0, 2), [null, 'gt.' + first.name])
    if (!headers['Content-Range']) assert.equal(calls.length, 3)
  }
  for (const nextPage of [
    () => Response.json([first]),
    () => Response.json({ code: '42501' }, { status: 403 }),
    () => Response.json({ code: '42P01', message: 'relation "public.open_kounter_schema_migrations" does not exist' }, { status: 404 })
  ]) {
    let calls = 0
    await assert.rejects(readAppliedPostgresMigrations(env, async () => {
      calls++
      assert.ok(calls <= 2, 'reader continued after an invalid page')
      return calls === 1 ? Response.json([first]) : nextPage()
    }))
    assert.equal(calls, 2)
  }
})

test('PostgreSQL names are case insensitive and require a configured migration directory', t => {
  const app = fixture(t, { config: postgresConfig })
  write(app.cwd, 'db/migrations/001-example.sql', 'SELECT 1;')
  for (const setting of ['PostgreSQL', ' POSTGRESQL ']) {
    const result = app.build({ OPEN_KOUNTER_STORAGE: setting })
    assert.equal(result.migrationCount, 1)
    assert.deepEqual(readdirSync(path.join(app.cwd, '.edgeone/postgres')), ['001-example.sql'])
  }
  for (const config of [publicConfig, { ...publicConfig, integrations: {} }, { ...publicConfig, integrations: { postgres: {} } }]) {
    const missing = fixture(t, { config })
    write(missing.cwd, 'db/migrations/001-example.sql', 'SELECT 1;')
    assert.throws(() => missing.build(postgresEnv), /migration/i)
    assert.equal(existsSync(path.join(missing.cwd, '.edgeone')), false)
  }
})

test('invalid SQL, unsupported top-level commands and paths fail before replacing the private copy', t => {
  const app = fixture(t, { config: postgresConfig })
  const filename = 'db/migrations/001-example.sql'
  const valid = 'SELECT 1;'
  write(app.cwd, filename, valid)
  app.build(postgresEnv)
  for (const [contents, message] of [
    ['-- no statements\n', /Empty/],
    [' '.repeat(10_000) + valid, /10000/],
    [' '.repeat(9_920) + valid, /10000/],
    ['SELECT 1; /* a nested /* x */ comment */ BEGIN;', /top-level/],
    ['START TRANSACTION READ ONLY;', /top-level/],
    ['DO $$ BEGIN NULL; END $$; COMMIT;', /top-level/],
    ["SELECT 'ROLLBACK'; -- comment\nROLLBACK WORK;", /top-level/],
    ['CREATE /* project extension */ EXTENSION test;', /top-level/],
    ['COPY test FROM STDIN;', /top-level/]
  ]) {
    write(app.cwd, filename, contents)
    assert.throws(() => app.build(postgresEnv), message)
    assertMigrationPackage(path.join(app.cwd, '.edgeone/postgres/001-example.sql'), valid)
  }
  const config = { ...publicConfig, integrations: { postgres: { migrations: '../dist' } } }
  write(app.cwd, 'edgeone.json', JSON.stringify(config))
  assert.throws(() => app.build(postgresEnv), /migrations path/)
})

test('migration inputs and private outputs cannot be redirected by symlinks', t => {
  for (const [link, target, type, env = postgresEnv] of [
    ['db', 'dist', 'dir'],
    ['db/migrations', 'dist', 'dir'],
    ['db/migrations/alias.sql', 'dist/favicon.png', 'file'],
    ['.edgeone/postgres', 'dist', 'dir'],
    ['.edgeone/postgres/001-example.sql', 'dist/favicon.png', 'file'],
    ['.edgeone/postgres/blob.txt', 'dist/favicon.png', 'file', { OPEN_KOUNTER_STORAGE: 'blob' }]
  ]) {
    const app = fixture(t, { config: postgresConfig })
    if (!['db', 'db/migrations'].includes(link)) write(app.cwd, 'db/migrations/001-example.sql', 'SELECT 1;')
    const dest = path.join(app.cwd, link)
    mkdirSync(path.dirname(dest), { recursive: true })
    symlinkSync(path.join(app.cwd, target), dest, type)
    assert.throws(() => app.build(env), /migrations/)
    assert.equal(existsSync(path.join(app.cwd, 'dist/001-example.sql')), false)
    assert.equal(readFileSync(path.join(app.cwd, 'dist/favicon.png'), 'utf8'), 'fixture favicon')
  }
})
