import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

import { createCounterStore } from '../cloud-functions/api/_counterStore.js'
import { createPostgresCounters } from '../cloud-functions/api/_postgresCounters.js'
import { createPostgresRpc, storageMode } from '../cloud-functions/api/_postgresRpc.js'
import { onRequest as counter } from '../cloud-functions/api/counter.js'

function environment() {
  return { OPEN_KOUNTER_STORAGE: 'postgresql', MY_PG_URL: 'https://pg.example/project/rest/v1/', MY_PG_SECRET_KEY: randomUUID() }
}
const encode = target => Buffer.from(target, 'utf16le').toString('hex')

test('PostgreSQL counters send the RPC contract and preserve special targets, repeated counts and snapshot values', async t => {
  const env = environment()
  const target = 'nul\0and\ud800尾'
  const key = encode(target)
  const record = { key, time: 7, created_at: 0, updated_at: 9 }
  const daily = { '2026-12-08': { sitePv: 1, siteUv: 2, pageViews: 3 } }
  const store = createCounterStore(null, env)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://pg.example/project/rest/v1/rpc/open_kounter_counters_v1')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.apikey, env.MY_PG_SECRET_KEY)
    assert.equal(options.headers.Authorization, `Bearer ${env.MY_PG_SECRET_KEY}`)
    assert.equal(options.redirect, 'error')
    const body = JSON.parse(options.body)
    calls.push(body)
    const responses = {
      get: record, inc: [7, 8], set: record, delete: 1, replace: 1,
      snapshot: { records: [record, { ...record, key: encode('__proto__') }], daily }
    }
    return Response.json(responses[body.op])
  })
  const expected = { target, time: 7, created_at: 0, updated_at: 9 }
  assert.deepEqual(await store.get(target), expected)
  assert.deepEqual(await store.increment([target, target]), [{ target, time: 7 }, { target, time: 8 }])
  assert.deepEqual(await store.set(target, '007'), expected)
  assert.deepEqual(await store.delete([target, target]), { targets: [target], deletedCount: 1 })
  const snapshot = await store.snapshot()
  assert.equal(snapshot.items.__proto__.target, '__proto__')
  assert.deepEqual(snapshot.items[target], expected)
  assert.deepEqual(snapshot.daily, daily)
  assert.equal(await store.replace({ [target]: expected }, daily, { onlyIfEmpty: true }), 1)
  assert.deepEqual(calls.map(call => call.op), ['get', 'inc', 'set', 'delete', 'snapshot', 'replace'])
  assert.deepEqual(calls[0].payload, { key })
  assert.deepEqual(calls[1].payload.keys, [key, key])
  assert.ok(Number.isSafeInteger(calls[1].payload.now))
  assert.deepEqual(calls[3].payload.keys, [key])
  assert.deepEqual(calls[5].payload, { records: [record], daily, onlyIfEmpty: true })
  assert.deepEqual(await store.delete([]), { targets: [], deletedCount: 0 })
  assert.deepEqual(await store.increment([]), [])
  await assert.rejects(store.delete([target, ' ']))
  await assert.rejects(store.replace({ a: 1 }, { '2026-02-30': {} }))
  assert.equal(calls.length, 6)
})

test('RPC configuration and response errors fail without leaking keys, replaying writes or falling back', async t => {
  const env = environment()
  assert.equal(storageMode({}), 'blob')
  assert.equal(storageMode({ OPEN_KOUNTER_STORAGE: 'blob' }), 'blob')
  assert.throws(() => createCounterStore(null, { OPEN_KOUNTER_STORAGE: 'postgre' }), /OPEN_KOUNTER_STORAGE/)
  assert.throws(() => createCounterStore(null, { OPEN_KOUNTER_STORAGE: 'postgresql' }), /incomplete/)
  for (const url of ['http://pg.example', 'https://username:password@pg.example', 'https://pg.example/?key=secret', ':::']) {
    assert.throws(() => createPostgresCounters({ ...env, MY_PG_URL: url }), /^Error: Invalid PostgreSQL URL$/)
  }
  const rpc = createPostgresRpc(env, 'open_kounter_counters_v1')
  const responses = [
    () => { throw new Error(env.MY_PG_SECRET_KEY) },
    () => new Response(env.MY_PG_SECRET_KEY, { status: 400 }),
    () => new Response(env.MY_PG_SECRET_KEY)
  ]
  const fetchMock = t.mock.method(globalThis, 'fetch', () => responses.shift()())
  for (const expected of ['PostgreSQL request failed', 'PostgreSQL request failed (HTTP 400)', 'Invalid PostgreSQL response']) {
    await assert.rejects(rpc('inc', { keys: [encode('page')], now: 1 }), { message: expected })
  }
  assert.equal(fetchMock.mock.callCount(), 3)
})

test('malformed or incomplete PostgreSQL data cannot become a successful counter or partial backup', async t => {
  const store = createPostgresCounters(environment())
  const target = 'page'
  const row = { key: encode(target), time: 1, created_at: 0, updated_at: 1 }
  const responses = [
    [{ ...row, key: '00' }, () => store.get(target)],
    [{ ...row, key: encode('other') }, () => store.get(target)],
    [[0], () => store.increment([target])],
    [[1], () => store.increment([target, target])],
    [2, () => store.delete([target])],
    [0, () => store.replace({ [target]: 1 })],
    [{ records: [row, row], daily: {} }, () => store.snapshot()],
    [{ records: [row] }, () => store.snapshot()],
    [{ records: [row], daily: { '2026-12-08': {} } }, () => store.snapshot()]
  ]
  let next
  t.mock.method(globalThis, 'fetch', () => Response.json(next))
  for (const [response, call] of responses) {
    next = response
    await assert.rejects(call(), /Invalid PostgreSQL counter response/)
  }
})

test('public counter GET and batch_inc use PostgreSQL from the normal request entry point', async t => {
  const env = environment()
  const calls = []
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const { op, payload } = JSON.parse(options.body)
    calls.push(op)
    if (op === 'get') return Response.json(null)
    assert.deepEqual(payload.keys, [encode('page'), encode('page')])
    return Response.json([1, 2])
  })
  const response = await counter({ env, request: new Request('https://example.test/api/counter?target=page') })
  assert.deepEqual((await response.json()).data, { target: 'page', time: 0, created_at: 0, updated_at: 0 })
  const batch = await counter({ env, request: new Request('https://example.test/api/counter', {
    method: 'POST', body: JSON.stringify({ action: 'batch_inc', requests: [{ target: 'page' }, { path: '/classes/Counter/page' }] })
  }) })
  assert.deepEqual((await batch.json()).data, [{ target: 'page', time: 1 }, { target: 'page', time: 2 }])
  assert.deepEqual(calls, ['get', 'inc'])
})
