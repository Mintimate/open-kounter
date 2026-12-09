import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Store } from '@edgeone/pages-blob'

import { onRequest as migrate } from '../cloud-functions/api/maintenance/storage.js'
import { onRequest as counter } from '../cloud-functions/api/counter.js'
import { onRequest as auth } from '../cloud-functions/api/auth.js'
import { onRequest as init } from '../cloud-functions/api/init.js'
import {
  COUNTERS_DOC_KEY,
  SYSTEM_STATE_KEY,
  challengeCleanupStateKey,
  consumedDocumentKey,
  oidcSessionKey,
  passkeyChallengeKey,
  passkeyCredentialKey,
  passkeyUserKey
} from '../cloud-functions/api/_blobStore.js'

const bytes = value => new TextEncoder().encode(JSON.stringify(value))
const hash = value => createHash('sha256').update(value).digest('hex')

function fixture(t) {
  const previous = process.env.PAGES_BLOB_DEPLOY_CREDENTIAL
  process.env.PAGES_BLOB_DEPLOY_CREDENTIAL = randomUUID()
  t.after(() => {
    if (previous === undefined) delete process.env.PAGES_BLOB_DEPLOY_CREDENTIAL
    else process.env.PAGES_BLOB_DEPLOY_CREDENTIAL = previous
  })
  const env = {
    OPEN_KOUNTER_MIGRATION_KEY: randomUUID(),
    OPEN_KOUNTER_STORAGE_MAINTENANCE: '1',
    MY_PG_SECRET_KEY: randomUUID(),
    MY_PG_URL: 'https://db.example'
  }
  const admin = randomUUID()
  const marker = randomUUID()
  const consumedChallengeId = randomUUID()
  const activeChallengeId = randomUUID()
  const sessionId = randomUUID()
  const userId = 'YWJjZGVmZ2hpamtsbW5vcA'
  const credId = 'Y3JlZC0x'

  const records = new Map([
    [SYSTEM_STATE_KEY, bytes({
      token: admin,
      allowedDomains: ['https://blog.example'],
      initializedAt: 100,
      updatedAt: 200,
      oidc: { issuer: 'https://idp.example', sub: 'owner-1', email: 'me@example.com', name: 'Owner', boundAt: 150 }
    })],
    [COUNTERS_DOC_KEY, bytes({
      items: { '/路径\ud800': { time: 3, created_at: 0, updated_at: 9 } },
      daily: { '2026-12-01': { sitePv: 3 } }
    })],
    [passkeyUserKey(userId), bytes({
      id: userId,
      username: 'admin',
      token: admin,
      credentialIds: [credId],
      createdAt: 10,
      updatedAt: 20
    })],
    [passkeyCredentialKey(credId), bytes({
      id: credId,
      userId,
      webAuthnUserID: userId,
      label: 'MacBook Touch ID',
      publicKey: 'cHVibGljLWtleQ',
      publicKeyFormat: 'cose',
      counter: 5,
      transports: ['internal'],
      deviceType: 'multiDevice',
      backedUp: true,
      createdAt: 12,
      lastUsedAt: 18
    })],
    [passkeyChallengeKey(activeChallengeId), bytes({
      challenge: marker,
      token: admin,
      purpose: 'registration',
      createdAt: 30,
      expiresAt: 90
    })],
    [consumedDocumentKey(passkeyChallengeKey(consumedChallengeId)), bytes({
      consumedAt: 40,
      expiresAt: 100
    })],
    [oidcSessionKey(sessionId), bytes({
      sessionId,
      sub: 'owner-1',
      issuer: 'https://idp.example',
      createdAt: 50,
      expiresAt: 110
    })],
    [challengeCleanupStateKey(), bytes({ cursor: { page: 'opaque', afterKey: 'old' }, updatedAt: 4 })]
  ])

  const stats = { reads: 0, lists: 0 }
  const hooks = {}
  t.mock.method(Store.prototype, 'get', async (key, options) => {
    stats.reads++
    const item = records.get(key)
    if (item === undefined) return null
    assert.equal(options.consistency, 'strong')
    if (options.type === 'json') return JSON.parse(new TextDecoder().decode(item))
    assert.equal(options.type, 'arrayBuffer')
    if (hooks.beforeGet) await hooks.beforeGet()
    return new Uint8Array(item).buffer
  })
  t.mock.method(Store.prototype, 'list', async options => {
    stats.lists++
    assert.equal(options.consistency, 'strong')
    const blobs = Array.from(records, ([key, value]) => ({ key, etag: hash(value) }))
    if (options.paginate === false) {
      assert.equal(options.limit, undefined)
      return { blobs: blobs.slice(0, 1000), ...(blobs.length > 1000 ? { cursor: marker } : {}) }
    }
    return { blobs: hooks.list?.(blobs, stats.lists) ?? blobs }
  })
  const calls = []
  const destination = {
    fingerprint: hash('destination'),
    counterCount: 0,
    dailyCount: 0,
    oidcCount: 0,
    passkeyCount: 0,
    ephemeralCount: 0,
    initialized: false
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://db.example/rest/v1/rpc/open_kounter_migrate_v1')
    assert.equal(options.headers.apikey, env.MY_PG_SECRET_KEY)
    assert.equal(options.redirect, 'error')
    const { op, payload } = JSON.parse(options.body)
    calls.push({ op, payload })
    if (hooks.rpc) return hooks.rpc(op, payload)
    if (op === 'plan') return Response.json({ ...destination, internalNote: marker })
    if (op === 'apply' && payload.expectedFingerprint !== destination.fingerprint) {
      return new Response(marker, { status: 409 })
    }
    return Response.json({
      verified: true,
      counterCount: payload.records?.length ?? 1,
      dailyCount: Object.keys(payload.daily ?? {}).length,
      oidcCount: payload.oidcIdentities?.length ?? 1,
      passkeyCount: payload.passkeyCredentials?.length ?? 1,
      ephemeralCount: payload.ephemeralTokens?.length ?? 3,
      initialized: payload.system?.token !== null,
      privateNote: marker
    })
  })
  const call = async (body, token = env.OPEN_KOUNTER_MIGRATION_KEY) => {
    const request = new Request('https://example.test/api/maintenance/storage', {
      method: 'POST', headers: token ? { Authorization: 'Bearer ' + token } : {}, body: JSON.stringify(body)
    })
    return (await migrate({ request, env })).json()
  }
  return { env, admin, marker, activeChallengeId, records, stats, hooks, calls, call, destination }
}

test('missing, short, ordinary admin and wrong credentials cause no source or destination access', async t => {
  const f = fixture(t)
  for (const key of [null, randomUUID(), f.admin]) {
    assert.equal((await f.call({ action: 'plan' }, key)).message, 'Unauthorized')
  }
  f.env.OPEN_KOUNTER_MIGRATION_KEY = 'short'
  assert.equal((await f.call({ action: 'apply' })).message, 'Unauthorized')
  assert.deepEqual(f.stats, { reads: 0, lists: 0 })
  assert.equal(f.calls.length, 0)
})

test('inspect isolates a single source page and the destination RPC, returning only fixed relational diagnostics', async t => {
  const f = fixture(t)
  const key = f.env.MY_PG_SECRET_KEY
  delete f.env.MY_PG_SECRET_KEY
  f.records.set('locks/diagnostic', bytes({ requestId: f.marker }))
  for (let i = 0; i < 1000; i++) f.records.set(oidcSessionKey('more-' + i), bytes({ createdAt: 1, expiresAt: 2 }))
  const sourceInput = { action: 'inspect', component: 'source' }
  assert.equal((await f.call(sourceInput, null)).message, 'Unauthorized')
  assert.equal((await f.call({ action: 'inspect', component: 'other' })).message, 'Unknown inspection component')
  const source = (await f.call(sourceInput)).data
  assert.ok(Number.isSafeInteger(source.elapsedMs) && source.elapsedMs >= 0)
  assert.deepEqual(source, {
    component: 'source',
    listedCount: 1000,
    hasMore: true,
    hasSystemState: true,
    hasCounters: true,
    hasLocks: true,
    elapsedMs: source.elapsedMs
  })
  assert.deepEqual(f.stats, { reads: 0, lists: 1 })
  assert.deepEqual(f.calls, [])

  f.env.MY_PG_SECRET_KEY = key
  const destination = (await f.call({ action: 'inspect', component: 'destination' })).data
  assert.ok(Number.isSafeInteger(destination.elapsedMs) && destination.elapsedMs >= 0)
  assert.deepEqual(destination, { component: 'destination', ...f.destination, elapsedMs: destination.elapsedMs })
  assert.deepEqual(f.stats, { reads: 0, lists: 1 })
  assert.deepEqual(f.calls, [{ op: 'plan', payload: {} }])
})

test('a large source scans with bounded concurrency and retains both complete inventories', async t => {
  const f = fixture(t)
  for (let i = 0; i < 100; i++) {
    f.records.set(oidcSessionKey('extra-' + i), bytes({ sessionId: 'extra-' + i, createdAt: 1, expiresAt: 2 }))
  }
  let pending = 0, highWater = 0
  f.hooks.beforeGet = async () => {
    highWater = Math.max(++pending, highWater)
    await new Promise(resolve => setImmediate(resolve))
    pending--
  }
  const plan = await f.call({ action: 'plan' })
  assert.equal(plan.data.source.ephemeralCount, 103)
  assert.ok(highWater > 10 && highWater <= 32)
  assert.equal(pending, 0)
  assert.equal(f.stats.lists, 2)
})

test('plan/apply/verify map Blob keys into relational tables, strip legacy plaintext passkey tokens, and expose summaries only', async t => {
  const f = fixture(t)
  const plan = await f.call({ action: 'plan' })
  assert.equal(plan.code, 0)
  assert.deepEqual(plan.data.destination, f.destination)
  const args = { action: 'apply', expectedSource: plan.data.source.fingerprint, expectedDestination: f.destination.fingerprint }
  const result = await f.call(args)
  assert.equal(result.code, 0, result.message)
  assert.equal(result.data.verified, true)
  assert.deepEqual((await f.call({ action: 'verify' })).data, result.data)

  const apply = f.calls.find(call => call.op === 'apply').payload
  assert.deepEqual(apply.records, [{ key: Buffer.from('/路径\ud800', 'utf16le').toString('hex'), time: 3, created_at: 0, updated_at: 9 }])
  assert.deepEqual(apply.daily, { '2026-12-01': { sitePv: 3, siteUv: 0, pageViews: 0 } })
  assert.equal(apply.system.token, f.admin)
  assert.equal(apply.oidcIdentities.length, 1)
  assert.equal(apply.passkeyUsers.length, 1)
  assert.equal(Object.hasOwn(apply.passkeyUsers[0], 'token'), false, 'plaintext token stripped from Passkey user')
  assert.equal(apply.passkeyCredentials[0].label, 'MacBook Touch ID')
  const migratedChallenge = apply.ephemeralTokens.find(tok => tok.id === f.activeChallengeId)
  assert.equal(Object.hasOwn(migratedChallenge.payload, 'token'), false, 'plaintext token stripped from challenge')

  const returned = JSON.stringify([plan, result])
  for (const sensitive of [f.admin, f.env.MY_PG_SECRET_KEY, f.env.OPEN_KOUNTER_MIGRATION_KEY, f.activeChallengeId, f.marker]) {
    assert.ok(!returned.includes(sensitive))
  }
})

test('changing, locked, orphaned, unknown-key or corrupt sources never reach the destination RPC', async t => {
  const f = fixture(t)
  const broken = [
    (items, n) => n === 2 ? items.map((row, i) => i ? row : { ...row, etag: hash('changed') }) : items,
    items => items.map(({ key }) => ({ key })),
    items => [...items, items[0]],
    items => items.filter(({ key }) => key !== SYSTEM_STATE_KEY),
    items => [...items, { key: 'locks/orphan', etag: hash('old') }],
    items => [...items, { key: 'missing/during-read', etag: hash('missing') }]
  ]
  for (f.hooks.list of broken) {
    f.stats.lists = 0
    assert.equal((await f.call({ action: 'verify' })).code, 1000)
  }
  delete f.hooks.list

  f.records.set(passkeyCredentialKey('orphan-cred'), bytes({ id: 'orphan-cred', userId: 'missing-user', publicKey: 'abc' }))
  assert.deepEqual(await f.call({ action: 'plan' }), { code: 1000, message: 'Source contains an orphaned Passkey credential' })
  f.records.delete(passkeyCredentialKey('orphan-cred'))

  f.records.set('misc/unsupported.json', bytes({ a: 1 }))
  assert.deepEqual(await f.call({ action: 'plan' }), { code: 1000, message: 'Source contains an unsupported document key' })
  f.records.delete('misc/unsupported.json')

  f.records.set(oidcSessionKey('corrupt'), Uint8Array.of(0xff, 0x00))
  assert.deepEqual(await f.call({ action: 'plan' }), { code: 1000, message: 'Source contains an invalid JSON document' })
  assert.deepEqual(f.calls, [])
})

test('source and destination digests, RPC failures and inconsistent verified counts fail closed', async t => {
  const f = fixture(t)
  const plan = (await f.call({ action: 'plan' })).data
  const args = { action: 'apply', expectedSource: plan.source.fingerprint, expectedDestination: plan.destination.fingerprint }
  assert.equal((await f.call({ ...args, expectedSource: hash('changed') })).message, 'Source changed since plan')
  assert.equal((await f.call({ ...args, expectedDestination: 'invalid' })).message, 'Missing destination fingerprint')
  assert.deepEqual(f.calls.map(call => call.op), ['plan'])
  assert.deepEqual(await f.call({ ...args, expectedDestination: hash('changed') }), { code: 1000, message: 'Storage migration failed' })
  assert.deepEqual(f.calls.map(call => call.op), ['plan', 'apply'])
  f.hooks.rpc = () => Response.json({ verified: true, counterCount: 0, dailyCount: 1, oidcCount: 1, passkeyCount: 1, ephemeralCount: 3, initialized: true })
  assert.equal((await f.call({ action: 'verify' })).message, 'Destination differs from source')
  f.hooks.rpc = () => Response.json({ ...f.destination, fingerprint: f.marker })
  assert.deepEqual(await f.call({ action: 'plan' }), { code: 1000, message: 'Invalid destination summary' })
})

test('maintenance mode blocks normal counter and authentication routes before performing I/O', async t => {
  const f = fixture(t)
  delete f.env.OPEN_KOUNTER_STORAGE_MAINTENANCE
  assert.deepEqual(await f.call({ action: 'apply' }), { code: 1000, message: 'Applying a migration requires storage maintenance mode' })
  f.env.OPEN_KOUNTER_STORAGE_MAINTENANCE = '1'
  for (const handler of [counter, auth, init]) {
    const request = new Request('https://example.test/api/any', { method: 'POST', body: JSON.stringify({ action: 'inc', target: 'a' }) })
    const response = await (await handler({ env: f.env, request })).json()
    assert.equal(response.code, 1000)
    assert.match(response.message, /维护/)
  }
  assert.deepEqual(f.stats, { reads: 0, lists: 0 })
  assert.deepEqual(f.calls, [])
  assert.equal((await f.call({ action: 'plan' })).code, 0)
})
