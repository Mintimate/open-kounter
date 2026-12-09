import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

import { createAuthStore } from '../cloud-functions/api/_authStore.js'
import { createPostgresRpc, PG_SCHEMA_NOT_INITIALIZED } from '../cloud-functions/api/_postgresRpc.js'
import { onRequest as auth } from '../cloud-functions/api/auth.js'
import { onRequest as passkey } from '../cloud-functions/api/passkey.js'

function pgEnv(extra = {}) {
  return {
    MY_PG_URL: 'https://db.example',
    MY_PG_SECRET_KEY: randomUUID(),
    ...extra
  }
}

function mockAuthRpc(t, handler, env = pgEnv()) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://db.example/rest/v1/rpc/open_kounter_auth_v1')
    assert.equal(options.headers.apikey, env.MY_PG_SECRET_KEY)
    assert.equal(options.headers.Authorization, `Bearer ${env.MY_PG_SECRET_KEY}`)
    const { op, payload } = JSON.parse(options.body)
    calls.push({ op, payload })
    return handler(op, payload)
  })
  return { env, store: createAuthStore({ env }), calls }
}

test('missing RPC function or uninitialized schema fails with actionable diagnostic without echoing upstream payloads', async t => {
  const env = pgEnv()
  const secret = env.MY_PG_SECRET_KEY
  const responses = [
    () => new Response(JSON.stringify({ code: 'PGRST202', message: `Could not find function (${secret})` }), { status: 404 }),
    () => new Response(JSON.stringify({ code: '42P01', message: `relation missing (${secret})` }), { status: 400 }),
    () => new Response(secret, { status: 404 })
  ]
  t.mock.method(globalThis, 'fetch', async () => responses.shift()())
  const rpc = createPostgresRpc(env, 'open_kounter_auth_v1')
  for (let i = 0; i < 3; i++) {
    await assert.rejects(rpc('get_state'), (err) => {
      assert.equal(err.message, PG_SCHEMA_NOT_INITIALIZED)
      assert.equal(err.message.includes(secret), false)
      return true
    })
  }
})

test('PostgreSQL relational auth store manages system config, multi-Passkey CRUD, and atomic ephemeral tokens', async t => {
  const state = {
    token: randomUUID(),
    allowedDomains: ['https://blog.example'],
    initializedAt: 100,
    updatedAt: 200,
    version: '3.0',
    passkeyCount: 2
  }
  const ephemeral = new Map()

  const { env, store, calls } = mockAuthRpc(t, (op, payload) => {
    if (op === 'get_state') return Response.json(state)
    if (op === 'init_token') return Response.json({ status: 'initialized' })
    if (op === 'sync_admin_token' || op === 'update_token') {
      state.token = payload.token || payload.newToken
      return Response.json(true)
    }
    if (op === 'set_allowed_domains') {
      state.allowedDomains = payload.allowedDomains
      return Response.json(payload.allowedDomains)
    }
    if (op === 'passkey_status') return Response.json({ enabled: true, count: 2 })
    if (op === 'passkey_list') {
      return Response.json({
        userId: 'YWJjZGVmZ2hpamtsbW5vcA',
        credentials: [
          { id: 'Y3JlZC0x', userId: 'YWJjZGVmZ2hpamtsbW5vcA', webAuthnUserID: 'YWJjZGVmZ2hpamtsbW5vcA', label: 'MacBook', deviceType: 'multiDevice', backedUp: true, transports: ['internal'], createdAt: 10, lastUsedAt: 20 },
          { id: 'Y3JlZC0y', userId: 'YWJjZGVmZ2hpamtsbW5vcA', webAuthnUserID: 'YWJjZGVmZ2hpamtsbW5vcA', label: 'YubiKey', deviceType: 'singleDevice', backedUp: false, transports: ['usb'], createdAt: 15, lastUsedAt: null }
        ]
      })
    }
    if (op === 'passkey_rename' || op === 'passkey_delete' || op === 'passkey_commit_counter') return Response.json(true)
    if (op === 'ephemeral_put') {
      const k = `${payload.kind}:${payload.id}`
      if (ephemeral.has(k)) return Response.json(false)
      ephemeral.set(k, { data: payload.data, expiresAt: payload.expiresAt, consumed: false })
      return Response.json(true)
    }
    if (op === 'ephemeral_get') {
      const item = ephemeral.get(`${payload.kind}:${payload.id}`)
      return Response.json(item && !item.consumed && item.expiresAt > payload.now ? item.data : null)
    }
    if (op === 'ephemeral_consume') {
      const item = ephemeral.get(`${payload.kind}:${payload.id}`)
      if (!item || item.consumed || item.expiresAt <= payload.now) return Response.json(null)
      item.consumed = true
      return Response.json(item.data)
    }
    if (op === 'ephemeral_cancel') {
      const k = `${payload.kind}:${payload.id}`
      if (ephemeral.get(k)?.consumed === false) ephemeral.delete(k)
      return Response.json(true)
    }
    if (op === 'cleanup_challenges') {
      return Response.json({ scanned: 12, deleted: 10, skipped: 2, failed: 0, hasMore: false })
    }
    throw new Error(`Unexpected op: ${op}`)
  })

  // 1. Auth status and token verification work without OIDC or storageMode fields
  const statusRes = await (await auth({
    env,
    request: new Request('https://counter.example/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'get_status' })
    })
  })).json()
  assert.deepEqual(statusRes, { code: 0, data: { hasAdminToken: false, initialized: true } })

  const verifyRes = await (await auth({
    env,
    request: new Request('https://counter.example/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: state.token })
    })
  })).json()
  assert.deepEqual(verifyRes, { code: 0, data: { authorized: true, initialized: true, hasAdminToken: false } })

  // 2. Passkey list/rename/delete work over PostgreSQL RPC
  const listRes = await (await passkey({
    env,
    request: new Request('https://counter.example/api/passkey', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ action: 'listCredentials', data: { username: 'admin' } })
    })
  })).json()
  assert.equal(listRes.code, 0)
  assert.equal(listRes.data.length, 2)
  assert.equal(listRes.meta.rpId, 'counter.example')

  // 3. Atomic one-time ephemeral consumption and cleanup (passkey kinds only)
  await assert.rejects(() => store.putEphemeral('oidc_session', 'sess-1', {}, 60_000), /Invalid ephemeral token kind/)
  assert.equal(await store.putEphemeral('passkey_management', 'grant-1', { userId: 'u1', verificationVersion: 1 }, 60_000), true)
  assert.equal(await store.putEphemeral('passkey_management', 'grant-1', { userId: 'u1', verificationVersion: 1 }, 60_000), false)
  const claims = await Promise.all(Array.from({ length: 5 }, () => store.consumeEphemeral('passkey_management', 'grant-1')))
  assert.equal(claims.filter(Boolean).length, 1)
  assert.equal(await store.peekEphemeral('passkey_management', 'grant-1'), null)

  const cleanupResult = await store.cleanupExpiredChallenges()
  assert.deepEqual(cleanupResult, { scanned: 12, deleted: 10, skipped: 2, failed: 0, hasMore: false })
  assert.ok(calls.length > 0)
})

test('malformed PostgreSQL auth responses fail closed', async t => {
  let reply = null
  const { store } = mockAuthRpc(t, () => Response.json(reply))
  for (const invalid of [
    [null, () => store.getState()],
    [{ token: 123, allowedDomains: [] }, () => store.getState()],
    [{ status: 'unknown' }, () => store.initToken({ token: 'abc' })],
    [false, () => store.updateToken('abc')],
    [{ enabled: true, count: 0 }, () => store.getPasskeyStatus('admin')],
    [{ scanned: -1, deleted: 0, skipped: 0, failed: 0, hasMore: false }, () => store.cleanupExpiredChallenges()]
  ]) {
    reply = invalid[0]
    await assert.rejects(invalid[1](), /Invalid PostgreSQL auth response/)
  }
})
