import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { PreconditionFailedError, Store } from '@edgeone/pages-blob'

import { COUNTERS_DOC_KEY } from '../../cloud-functions/api/_blobStore.js'
import { onRequest } from '../../cloud-functions/api/counter.js'
import { testDocumentStorage } from './postgresDocuments.js'
import { createMigrationInstaller } from './postgresMigrations.js'

// Opt-in. PGHOST must name a local PostgreSQL installation with the three Makers roles.
// NODE_PATH can point at a separate installation of the pg test driver.
const rpcNames = ['open_kounter_auth_v1', 'open_kounter_counters_v1', 'open_kounter_migrate_v1']
const roles = ['anon', 'authenticated', 'service_role']
const encodeTarget = target => Buffer.from(target, 'utf16le').toString('hex')

async function openTestDatabase(t) {
  const { Client, Pool } = createRequire(import.meta.url)('pg')
  const host = process.env.PGHOST
  assert.ok(host && (host.startsWith('/') || ['localhost', '127.0.0.1', '::1'].includes(host)), 'Set PGHOST to a local test server')
  const admin = new Client({ host, database: 'postgres' })
  await admin.connect()
  const database = 'open_kounter_test_' + randomUUID().replaceAll('-', '')
  let pool
  let created = false
  t.after(async () => {
    try {
      if (pool) await pool.end()
      if (created) await admin.query('DROP DATABASE ' + database)
    } finally {
      await admin.end()
    }
  })
  const available = await admin.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])', [roles])
  assert.equal(available.rowCount, roles.length, 'Create local test roles anon, authenticated and service_role')
  await admin.query('CREATE DATABASE ' + database)
  created = true
  pool = new Pool({ host, database, max: 10 })
  // Makers grants API roles access to newly created public objects. Exercise the
  // explicit revocations even when running in a stock, local PostgreSQL cluster.
  for (const role of roles) {
    await pool.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ' + role)
    await pool.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ' + role)
  }
  return pool
}

function mockBlob(t) {
  const data = new Map()
  let activeStore = data
  let enabled = false
  let forbiddenCalls = 0
  const original = process.env.PAGES_BLOB_DEPLOY_CREDENTIAL
  process.env.PAGES_BLOB_DEPLOY_CREDENTIAL = randomUUID()
  t.after(() => {
    if (original === undefined) delete process.env.PAGES_BLOB_DEPLOY_CREDENTIAL
    else process.env.PAGES_BLOB_DEPLOY_CREDENTIAL = original
  })
  const guard = () => {
    if (enabled) return
    forbiddenCalls++
    throw new Error('PostgreSQL mode accessed Blob')
  }
  t.mock.method(Store.prototype, 'get', async (key, options) => {
    guard()
    if (!activeStore.has(key)) return null
    if (options?.type === 'arrayBuffer') return new TextEncoder().encode(JSON.stringify(activeStore.get(key))).buffer
    return structuredClone(activeStore.get(key))
  })
  t.mock.method(Store.prototype, 'setJSON', async (key, value, options) => {
    guard()
    if (options?.onlyIfNew && activeStore.has(key)) throw new PreconditionFailedError()
    activeStore.set(key, structuredClone(value))
  })
  t.mock.method(Store.prototype, 'delete', async key => { guard(); activeStore.delete(key) })
  t.mock.method(Store.prototype, 'list', async () => {
    guard()
    return { blobs: Array.from(activeStore, ([key, value]) => ({
      key, etag: createHash('sha256').update(JSON.stringify(value)).digest('hex')
    })) }
  })
  t.after(() => assert.equal(forbiddenCalls, 0, 'PostgreSQL actions accessed Blob'))
  return { data, async sourceOnly(callback, selected = data) {
    activeStore = selected
    enabled = true
    try {
      return await callback()
    } finally {
      enabled = false
      activeStore = data
    }
  } }
}

function mockPostgrest(t, pool, env) {
  // Exercise the production HTTP request/JSONB response contract. Only the network
  // hop is simulated. PostgreSQL runs the installed SQL under the actual API role.
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init)
    const rpcName = new URL(request.url).pathname.split('/').at(-1)
    assert.ok(rpcNames.includes(rpcName))
    assert.equal(request.url, env.MY_PG_URL + '/rest/v1/rpc/' + rpcName)
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.get('apikey'), env.MY_PG_SECRET_KEY)
    assert.equal(request.headers.get('authorization'), 'Bearer ' + env.MY_PG_SECRET_KEY)
    const { op, payload } = await request.json()
    const db = await pool.connect()
    try {
      await db.query('BEGIN')
      await db.query('SET LOCAL ROLE service_role')
      const result = await db.query('SELECT public.' + rpcName + '($1, $2::jsonb) AS data', [op, payload])
      await db.query('COMMIT')
      return Response.json(result.rows[0].data)
    } catch (error) {
      await db.query('ROLLBACK')
      return Response.json({ code: error.code, message: error.message }, { status: 400 })
    } finally {
      db.release()
    }
  })
}

async function api(env, body, { get, admin, origin } = {}) {
  const url = new URL('https://site.example/api/counter')
  if (get !== undefined) url.searchParams.set('target', get)
  const headers = { 'Content-Type': 'application/json' }
  if (admin) headers.Authorization = 'Bearer ' + env.ADMIN_TOKEN
  if (origin) headers.Origin = origin
  const request = new Request(url, get === undefined
    ? { method: 'POST', headers, body: JSON.stringify(body) }
    : { headers })
  const response = await onRequest({ request, env })
  assert.equal(response.status, 200)
  return response.json()
}

async function ok(env, body, options) {
  const result = await api(env, body, options)
  assert.equal(result.code, 0, result.message)
  return result.data
}

test('Open Kounter APIs backed by PostgreSQL', { skip: process.env.OPEN_KOUNTER_TEST_PG !== '1' }, async t => {
  const pool = await openTestDatabase(t)
  const migrations = await createMigrationInstaller(t, pool)
  assert.deepEqual(await migrations.install(), migrations.names)
  assert.deepEqual(await migrations.install(), [])
  const blobEnv = { ADMIN_TOKEN: randomUUID() }
  const env = { ...blobEnv, OPEN_KOUNTER_STORAGE: 'postgresql', MY_PG_URL: 'https://db.example', MY_PG_SECRET_KEY: randomUUID() }
  const blob = mockBlob(t)
  mockPostgrest(t, pool, env)
  const admin = { admin: true }
  const empty = () => ok(env, { action: 'import_all', data: { counters: {}, daily: {} } }, admin)

  await t.test('only the service role can call the public RPC and no API role can access its tables', async () => {
    const tables = (await pool.query("SELECT oid, relname, relrowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND starts_with(relname, 'open_kounter_')")).rows
    assert.equal(tables.length, 9)
    assert.ok(tables.every(table => table.relrowsecurity))
    for (const role of roles) {
      for (const table of tables) {
        if (table.relname === 'open_kounter_schema_migrations' && role === 'service_role') {
          const acl = await pool.query("SELECT has_column_privilege($1, $2::oid, 'name', 'SELECT') AND has_column_privilege($1, $2::oid, 'sha256', 'SELECT') AS can_read, has_table_privilege($1, $2::oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($1, $2::oid, 'INSERT,UPDATE,REFERENCES') AS can_write", [role, table.oid])
          assert.deepEqual(acl.rows[0], { can_read: true, can_write: false })
          continue
        }
        const acl = await pool.query("SELECT has_table_privilege($1, $2::oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($1, $2::oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS allowed", [role, table.oid])
        assert.equal(acl.rows[0].allowed, false, role + ' access to ' + table.relname)
      }
      const functions = await pool.query("SELECT proname, has_function_privilege($1, oid, 'EXECUTE') AS allowed FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND starts_with(proname, 'open_kounter_')", [role])
      assert.deepEqual(functions.rows.filter(f => f.allowed).map(f => f.proname).sort(), role === 'service_role' ? rpcNames : [])
    }
  })

  await t.test('simultaneous first imports install exactly one complete snapshot', async () => {
    const payload = { records: [{ key: encodeTarget('/seed'), time: 12, created_at: 0, updated_at: 20 }], daily: {}, onlyIfEmpty: true }
    const importOnce = () => pool.query('SELECT public.open_kounter_counters_v1($1, $2::jsonb) AS count', ['replace', payload])
    const outcomes = await Promise.allSettled([importOnce(), importOnce()])
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal((await ok(env, null, { get: '/seed' })).time, 12)
  })

  await t.test('Blob export imports to PostgreSQL and round-trips every counter and daily bucket', async () => {
    const odd = 'visit' + String.fromCharCode(0, 55296) + '🪶'
    const source = { counters: Object.fromEntries([['__proto__', 7], [odd, Number.MAX_SAFE_INTEGER], ['/a', 0]]),
      daily: { '2026-01-02': { sitePv: 8, siteUv: 5, pageViews: 6 } }, allowedDomains: ['https://site.example'] }
    const snapshot = await blob.sourceOnly(async () => {
      await ok(blobEnv, { action: 'import_all', data: source }, admin)
      return ok(blobEnv, { action: 'export_all' }, admin)
    })
    const blobCounters = structuredClone(blob.data.get(COUNTERS_DOC_KEY))
    await ok(env, { action: 'import_all', data: snapshot }, admin)
    const after = await ok(env, { action: 'export_all' }, admin)
    assert.deepEqual(after.counters, snapshot.counters)
    assert.deepEqual(after.daily, snapshot.daily)
    assert.deepEqual(after.allowedDomains, snapshot.allowedDomains)
    assert.deepEqual(blob.data.get(COUNTERS_DOC_KEY), blobCounters)
    const over = await api(env, { action: 'batch_inc', requests: [{ target: '/a' }, { target: odd }] })
    assert.equal(over.code, 1000)
    assert.deepEqual((await ok(env, { action: 'export_all' }, admin)).counters, snapshot.counters)
    const denied = await api(env, { action: 'inc', target: '/a' }, { origin: 'https://other.example' })
    assert.equal(denied.code, 1000)
    const allowed = await ok(env, { action: 'inc', target: '/a' }, { origin: 'https://site.example' })
    assert.equal(allowed.time, 1)
  })

  await t.test('counts, pagination, summary and deletes retain the API contract', async () => {
    await empty()
    assert.equal((await ok(env, null, { get: '/absent' })).time, 0)
    assert.equal((await api(env, { action: 'set', target: '/one', value: 8 })).code, 1000)
    const first = await ok(env, { action: 'set', target: '/one', value: 8 }, admin)
    assert.equal(first.time, 8)
    const batch = await ok(env, { action: 'batch_inc', requests: [{ target: '/one' }, { target: 'site-uv' }, { target: '/one' }] })
    assert.deepEqual(batch.map(item => item.time), [9, 1, 10])
    assert.deepEqual(await ok(env, { action: 'batch_inc', requests: [] }), [])
    const listed = await ok(env, { action: 'list', pageSize: 1, filter: 'pages', includeSummary: true }, admin)
    assert.equal(listed.total, 1)
    assert.equal(listed.items[0].count, 10)
    assert.equal(listed.summary.today.pageViews, 2)
    assert.equal(listed.summary.today.siteUv, 1)
    const bad = await api(env, { action: 'import_all', data: { counters: { '/one': -1 } } }, admin)
    assert.equal(bad.code, 1000)
    assert.equal((await ok(env, null, { get: '/one' })).time, 10)
    assert.equal((await ok(env, { action: 'batch_delete', targets: ['/one', '/one', '/absent'] }, admin)).deletedCount, 1)
    assert.equal((await ok(env, null, { get: '/one' })).time, 0)
  })

  await t.test('concurrent reverse-order batches return a gapless sequence for each target', async () => {
    await empty()
    const count = 60
    const jobs = Array.from({ length: count }, (_, i) => i % 2 ? ['site-pv', '/hot', '/hot'] : ['/hot', '/hot', 'site-pv'])
    const results = await Promise.all(jobs.map(targets => ok(env, { action: 'batch_inc', requests: targets.map(target => ({ target })) })))
    for (const [target, n] of [['site-pv', count], ['/hot', count * 2]]) {
      const times = results.flat().filter(row => row.target === target).map(row => row.time).sort((a, b) => a - b)
      assert.deepEqual(times, Array.from({ length: n }, (_, i) => i + 1))
      assert.equal((await ok(env, null, { get: target })).time, n)
    }
    const mixed = Array.from({ length: 30 }, (_, i) => i % 2
      ? ok(env, { action: 'batch_delete', targets: ['/x', '/y'] }, admin)
      : ok(env, { action: 'batch_inc', requests: [{ target: '/y' }, { target: '/x' }] }))
    await Promise.all(mixed)
    const { today } = await ok(env, { action: 'summary' }, admin)
    assert.equal(today.sitePv, count)
    assert.equal(today.pageViews, count * 2 + 30)
  })
  await t.test('invalid direct RPC requests roll back before counters or daily buckets can change', async () => {
    const rpc = (op, payload) => pool.query('SELECT public.open_kounter_counters_v1($1, $2::jsonb) AS data', [op, payload])
    const first = { key: encodeTarget('/preserve'), time: 23, created_at: 1, updated_at: 2 }
    const bucket = { sitePv: 1, siteUv: 2, pageViews: 3 }
    await rpc('replace', { records: [first], daily: { '2024-02-29': bucket } })
    const before = (await rpc('snapshot', {})).rows
    for (const [op, payload] of [
      ['set', { key: '2000', value: 1, now: 5 }],
      ['inc', { keys: Array(101).fill(first.key), now: 123 }],
      ['replace', { records: [], daily: { '2026-02-29': bucket } }],
      ['replace', { records: [first, first], daily: {} }]
    ]) {
      await assert.rejects(rpc(op, payload))
      assert.deepEqual((await rpc('snapshot', {})).rows, before)
    }
    assert.deepEqual(await migrations.install(), [])
    assert.deepEqual((await rpc('snapshot', {})).rows, before)
  })

  await t.test('supplied backup round-trips every counter and daily bucket', { skip: !process.env.OPEN_KOUNTER_TEST_SNAPSHOT }, async t => {
    const raw = JSON.parse(await readFile(process.env.OPEN_KOUNTER_TEST_SNAPSHOT, 'utf8'))
    const source = raw.code === 0 ? raw.data : raw
    const data = { counters: source.counters ?? source.items, daily: source.daily ?? {} }
    await empty()
    await ok(env, { action: 'import_all', data }, admin)
    assert.deepEqual(await migrations.install(), [])
    const exported = await ok(env, { action: 'export_all' }, admin)
    const records = Object.entries(data.counters)
    assert.equal(Object.keys(exported.counters).length, records.length)
    const matches = records.every(([target, record]) => {
      const actual = exported.counters[target]
      return Object.hasOwn(exported.counters, target) && actual.target === target
        && actual.time === Number(record?.time ?? record)
        && (record?.created_at == null || record.created_at === actual.created_at)
        && (record?.updated_at == null || record.updated_at === actual.updated_at)
    })
    assert.ok(matches, 'Counter data differs from the source file')
    assert.ok(isDeepStrictEqual(data.daily, exported.daily), 'Daily buckets differ from the source file')
    const restored = await blob.sourceOnly(async () => {
      await ok(blobEnv, { action: 'import_all', data: exported }, admin)
      return ok(blobEnv, { action: 'export_all' }, admin)
    }, new Map())
    assert.ok(isDeepStrictEqual(restored.counters, exported.counters), 'Restored counters differ from the export')
    assert.ok(isDeepStrictEqual(restored.daily, data.daily), 'Restored daily buckets differ from the source')
    t.diagnostic('Verified ' + records.length + ' counters and ' + Object.keys(data.daily).length + ' daily buckets')
  })

  await testDocumentStorage(t, env, blob)

  await t.test('reinstalling all migrations preserves populated v1 tables and the migration generation', async () => {
    const exported = () => pool.query("SELECT public.open_kounter_migrate_v1('export', '{}'::jsonb) AS backup")
    const before = (await exported()).rows[0].backup
    assert.equal(before.plan.counterCount, 1)
    assert.equal(before.plan.dailyCount, 1)
    assert.equal(before.plan.oidcCount, 1)
    assert.equal(before.snapshot.passkeyUsers.length, 1)
    assert.equal(before.plan.passkeyCount, 1)
    assert.equal(before.plan.ephemeralCount, 2)
    assert.equal(before.plan.initialized, true)
    assert.deepEqual(await migrations.install(), [])
    assert.deepEqual((await exported()).rows[0].backup, before)
  })
})

test('a conflicting table is never adopted or recorded as migrated', { skip: process.env.OPEN_KOUNTER_TEST_PG !== '1' }, async t => {
  const pool = await openTestDatabase(t)
  const migrations = await createMigrationInstaller(t, pool)
  await pool.query("CREATE TABLE public.open_kounter_counters (foreign_item text); INSERT INTO public.open_kounter_counters VALUES ('preserve')")
  await assert.rejects(migrations.install(), /already exists|not an Open Kounter table/i)
  assert.deepEqual((await pool.query('SELECT * FROM public.open_kounter_counters')).rows, [{ foreign_item: 'preserve' }])
  assert.equal((await pool.query("SELECT to_regclass('public.open_kounter_schema_migrations') AS ledger")).rows[0].ledger, null)
  await pool.query('CREATE TABLE public.open_kounter_schema_migrations (name text, sha256 text)')
  await assert.rejects(migrations.install(), /already exists|not an Open Kounter table/i)
  assert.deepEqual((await pool.query('SELECT * FROM public.open_kounter_schema_migrations')).rows, [])
  assert.deepEqual((await pool.query('SELECT * FROM public.open_kounter_counters')).rows, [{ foreign_item: 'preserve' }])
})
