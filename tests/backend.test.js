import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, mock, test } from 'node:test'

import { assertionResponse, fixture, origin, registrationResponse } from './fixtures/passkey.js'
import { isCounterOriginAllowed, normalizeAllowedDomains } from '../cloud-functions/api/_counterValidation.js'
import { getPasskeyConfig } from '../cloud-functions/api/_passkey.js'
import { onRequest as auth } from '../cloud-functions/api/auth.js'
import { onRequest as counter } from '../cloud-functions/api/counter.js'
import { onRequest as init } from '../cloud-functions/api/init.js'
import { onRequest as passkey } from '../cloud-functions/api/passkey.js'

const encodeKey = target => Buffer.from(target, 'utf16le').toString('hex')
const decodeKey = key => Buffer.from(key, 'hex').toString('utf16le')

let env, state, users, credentials, ephemeral, counters, daily, rpcWrites

beforeEach(() => {
  env = {
    ADMIN_TOKEN: randomUUID(),
    MY_PG_URL: 'https://db.example',
    MY_PG_SECRET_KEY: randomUUID()
  }
  state = { token: null, allowedDomains: [], initializedAt: 0, updatedAt: 0, version: '3.0' }
  users = new Map()
  credentials = new Map()
  ephemeral = new Map()
  counters = new Map()
  daily = {}
  rpcWrites = []

  mock.method(globalThis, 'fetch', async (url, options) => {
    const { op, payload } = JSON.parse(options.body)
    if (url.endsWith('/open_kounter_auth_v1')) {
      return Response.json(handleAuthRpc(op, payload))
    }
    if (url.endsWith('/open_kounter_counters_v1')) {
      return Response.json(handleCounterRpc(op, payload))
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })
  mock.method(console, 'error', () => {})
})

afterEach(() => {
  mock.restoreAll()
})

function handleAuthRpc(op, payload) {
  if (op === 'get_state') {
    return { ...state, passkeyCount: credentials.size }
  }
  if (op === 'init_token') {
    rpcWrites.push(op)
    if (state.token) {
      if (payload.envAdminToken && state.token !== payload.envAdminToken) {
        state.token = payload.envAdminToken
        state.updatedAt = payload.now
        return { status: 'synced' }
      }
      return { status: 'already_initialized' }
    }
    state.token = payload.token
    state.initializedAt = payload.now
    state.updatedAt = payload.now
    return { status: 'initialized' }
  }
  if (op === 'sync_admin_token' || op === 'update_token') {
    rpcWrites.push(op)
    state.token = payload.token || payload.newToken
    state.updatedAt = payload.now
    return true
  }
  if (op === 'set_allowed_domains') {
    rpcWrites.push(op)
    state.allowedDomains = [...payload.allowedDomains]
    state.updatedAt = payload.now
    return state.allowedDomains
  }
  if (op === 'passkey_status') {
    const count = [...credentials.values()].filter(c => users.get(c.userId)?.username === payload.username).length
    return { enabled: count > 0, count }
  }
  if (op === 'passkey_list') {
    const user = [...users.values()].find(u => u.username === payload.username)
    const list = user
      ? [...credentials.values()].filter(c => c.userId === user.userId).sort((a, b) => a.createdAt - b.createdAt)
      : []
    return { userId: user?.userId ?? null, credentials: list }
  }
  if (op === 'passkey_register') {
    rpcWrites.push(op)
    const { userId, username, credential, now } = payload
    users.set(userId, { userId, username, createdAt: users.get(userId)?.createdAt || now, updatedAt: now })
    const existing = credentials.get(credential.id)
    if (existing && existing.userId !== userId) throw new Error('Credential already registered')
    const count = [...credentials.values()].filter(c => c.userId === userId).length
    if (!existing && count >= 20) throw new Error('Maximum Passkey limit reached')
    const label = (credential.label || '').trim() || existing?.label || `Passkey ${count + 1}`
    credentials.set(credential.id, {
      id: credential.id,
      userId,
      webAuthnUserID: credential.webAuthnUserID,
      label,
      publicKey: credential.publicKey,
      publicKeyFormat: credential.publicKeyFormat || 'cose',
      counter: credential.counter,
      transports: credential.transports || [],
      deviceType: credential.deviceType || 'singleDevice',
      backedUp: Boolean(credential.backedUp),
      createdAt: existing?.createdAt || now,
      lastUsedAt: existing?.lastUsedAt ?? null
    })
    return { credentialId: credential.id, label }
  }
  if (op === 'passkey_get_credential') {
    const cred = credentials.get(payload.credentialId)
    if (!cred) return null
    const user = users.get(cred.userId)
    return { ...cred, username: user.username }
  }
  if (op === 'passkey_commit_counter') {
    rpcWrites.push(op)
    const cred = credentials.get(payload.credentialId)
    if (!cred || cred.userId !== payload.userId) return false
    if (!(payload.newCounter > cred.counter || (payload.newCounter === 0 && cred.counter === 0))) return false
    cred.counter = payload.newCounter
    cred.publicKey = payload.publicKey
    cred.publicKeyFormat = payload.publicKeyFormat || 'cose'
    if (payload.deviceType) cred.deviceType = payload.deviceType
    if (payload.backedUp !== undefined) cred.backedUp = payload.backedUp
    cred.lastUsedAt = payload.now
    return true
  }
  if (op === 'passkey_rename') {
    rpcWrites.push(op)
    const cred = credentials.get(payload.credentialId)
    const user = cred && users.get(cred.userId)
    if (!cred || user?.username !== payload.username) return false
    cred.label = payload.label.trim()
    return true
  }
  if (op === 'passkey_delete') {
    rpcWrites.push(op)
    const cred = credentials.get(payload.credentialId)
    const user = cred && users.get(cred.userId)
    if (!cred || user?.username !== payload.username) return false
    credentials.delete(payload.credentialId)
    return true
  }
  if (op === 'ephemeral_put') {
    const k = `${payload.kind}:${payload.id}`
    if (ephemeral.has(k)) return false
    ephemeral.set(k, { data: payload.data, expiresAt: payload.expiresAt, consumedAt: null })
    return true
  }
  if (op === 'ephemeral_get') {
    const item = ephemeral.get(`${payload.kind}:${payload.id}`)
    return item && item.consumedAt === null && item.expiresAt > payload.now ? item.data : null
  }
  if (op === 'ephemeral_consume') {
    const item = ephemeral.get(`${payload.kind}:${payload.id}`)
    if (!item || item.consumedAt !== null || item.expiresAt <= payload.now) return null
    item.consumedAt = payload.now
    const data = item.data
    item.data = null
    return data
  }
  if (op === 'ephemeral_cancel') {
    const k = `${payload.kind}:${payload.id}`
    if (ephemeral.get(k)?.consumedAt === null) ephemeral.delete(k)
    return true
  }
  throw new Error(`Unexpected auth op: ${op}`)
}

function handleCounterRpc(op, payload) {
  if (op === 'get') return counters.get(payload.key) ?? null
  if (op === 'inc') {
    rpcWrites.push(op)
    const nextCounts = payload.keys.map(key => {
      const prev = counters.get(key)
      const time = (prev?.time ?? 0) + 1
      if (!Number.isSafeInteger(time)) throw new Error('Counter overflow')
      counters.set(key, { key, time, created_at: prev?.created_at || payload.now, updated_at: payload.now })
      return time
    })
    return nextCounts
  }
  if (op === 'set') {
    rpcWrites.push(op)
    const prev = counters.get(payload.key)
    const rec = { key: payload.key, time: payload.value, created_at: prev?.created_at || payload.now, updated_at: payload.now }
    counters.set(payload.key, rec)
    return rec
  }
  if (op === 'delete') {
    rpcWrites.push(op)
    let deleted = 0
    for (const key of payload.keys) if (counters.delete(key)) deleted++
    return deleted
  }
  if (op === 'snapshot') {
    return { records: [...counters.values()], daily: structuredClone(daily) }
  }
  if (op === 'replace') {
    rpcWrites.push(op)
    counters = new Map(payload.records.map(r => [r.key, r]))
    daily = structuredClone(payload.daily)
    return payload.records.length
  }
  throw new Error(`Unexpected counter op: ${op}`)
}

async function call(handler, body, headers = {}) {
  const response = await handler({ env, request: new Request(`${origin}/api/test`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body)
  }) })
  return response.json()
}
const adminHeaders = () => ({ Authorization: `Bearer ${env.ADMIN_TOKEN}` })

function seedCredential(f, legacy = false) {
  users.set(f.userId, { userId: f.userId, username: 'admin', createdAt: 1, updatedAt: 1 })
  credentials.set(f.id, {
    id: f.id,
    userId: f.userId,
    webAuthnUserID: f.userId,
    label: 'Seed Key',
    counter: 0,
    publicKey: legacy ? registrationResponse(f, 'unused').response.attestationObject : Buffer.from(f.publicKeyBytes).toString('base64url'),
    publicKeyFormat: legacy ? 'legacy' : 'cose',
    transports: ['internal'],
    deviceType: 'singleDevice',
    backedUp: false,
    createdAt: 1,
    lastUsedAt: null
  })
}

async function authenticationOptions(purpose = 'authentication') {
  const result = await call(passkey, { action: 'generateAuthenticationOptions', data: { username: 'admin', purpose } })
  assert.equal(result.code, 0)
  return result.data
}

test('administration uses ADMIN_TOKEN when set and stored token otherwise, and init initializes once', async () => {
  delete env.ADMIN_TOKEN
  const firstToken = randomUUID()
  assert.equal((await call(init, { token: firstToken })).code, 0)
  assert.equal((await call(init, { token: randomUUID() })).code, 1000)

  const list = token => call(passkey, { action: 'listCredentials', data: { username: 'admin' } },
    { Authorization: `Bearer ${token}` })
  assert.equal((await list(firstToken)).code, 0)

  env.ADMIN_TOKEN = randomUUID()
  assert.equal((await list(firstToken)).code, 1000)
  assert.equal((await list(env.ADMIN_TOKEN)).code, 0)
})

test('Passkey registration validates attestation and stores a real COSE key without plaintext admin token', async () => {
  const f = fixture()
  const options = await call(passkey, { action: 'generateRegistrationOptions', data: { username: 'admin', token: env.ADMIN_TOKEN, label: 'MacBook' } })
  const response = registrationResponse(f, options.data.options.challenge)
  const result = await call(passkey, { action: 'verifyRegistration', data: { challengeId: options.data.challengeId, response } })
  assert.equal(result.code, 0)
  const stored = credentials.get(f.id)
  assert.equal(stored.publicKeyFormat, 'cose')
  assert.equal(stored.publicKey, Buffer.from(f.publicKeyBytes).toString('base64url'))
  assert.equal(stored.label, 'MacBook')
  assert.equal(JSON.stringify([...users.values(), ...credentials.values(), ...ephemeral.values()]).includes(env.ADMIN_TOKEN), false)
})

test('Passkey rejects registration with a wrong RP ID or absent user verification', async () => {
  for (const invalid of [{ rp: 'other.example' }, { flags: 0x41 }]) {
    const f = fixture()
    const options = await call(passkey, { action: 'generateRegistrationOptions', data: { username: 'admin', token: env.ADMIN_TOKEN } })
    const result = await call(passkey, { action: 'verifyRegistration', data: {
      challengeId: options.data.challengeId, response: registrationResponse(f, options.data.options.challenge, invalid)
    } })
    assert.equal(result.code, 1000)
    assert.equal(credentials.has(f.id), false)
  }
})

test('Passkey verifies signed assertions for both current and legacy credential formats', async () => {
  for (const legacy of [false, true]) {
    const f = fixture()
    seedCredential(f, legacy)
    const options = await authenticationOptions()
    const body = { action: 'verifyAuthentication', data: { challengeId: options.challengeId, response: assertionResponse(f, options.options.challenge) } }
    const result = await call(passkey, body)
    assert.equal(result.code, 0)
    assert.equal(result.data.token, env.ADMIN_TOKEN)
    assert.equal(credentials.get(f.id).counter, 1)
    assert.equal(credentials.get(f.id).publicKeyFormat, 'cose')
    assert.equal((await call(passkey, body)).code, 1000, 'challenge cannot be replayed')
  }
})

test('Passkey rejects missing/invalid signatures, wrong origin/RP, no UV and stale signature counters', async () => {
  const f = fixture()
  seedCredential(f)
  const mutations = [
    (response) => { delete response.response.signature },
    (response) => { response.response.signature = randomBytes(64).toString('base64url') },
    null, null, null, null
  ]
  const optionsOverrides = [{}, {}, { requestOrigin: 'https://other.example' }, { rp: 'other.example' }, { flags: 1 }, { count: 0 }]
  credentials.get(f.id).counter = 1
  for (let i = 0; i < mutations.length; i++) {
    const options = await authenticationOptions()
    const response = assertionResponse(f, options.options.challenge, { count: 2, ...optionsOverrides[i] })
    mutations[i]?.(response)
    const result = await call(passkey, { action: 'verifyAuthentication', data: { challengeId: options.challengeId, response } })
    assert.equal(result.code, 1000)
    assert.equal(result.data?.token, undefined)
  }
})

test('Passkey management requires its own signed ceremony and grants only one token change', async () => {
  const f = fixture()
  seedCredential(f)
  const login = await authenticationOptions()
  const wrongPurpose = await call(passkey, { action: 'generateManagementToken', data: {
    challengeId: login.challengeId, response: assertionResponse(f, login.options.challenge)
  } })
  assert.equal(wrongPurpose.code, 1000)
  const options = await authenticationOptions('management')
  const result = await call(passkey, { action: 'generateManagementToken', data: {
    challengeId: options.challengeId, response: assertionResponse(f, options.options.challenge)
  } })
  assert.equal(result.code, 0)
  const body = { managementToken: result.data.managementToken, newToken: randomUUID() }
  assert.equal((await call(auth, body)).code, 0)
  assert.equal((await call(auth, body)).code, 1000)
})

test('Passkey trusted origin is not derived from caller Origin/Referer', () => {
  const request = new Request(`${origin}/api/passkey`, { headers: { Origin: 'https://attacker.example', Referer: 'https://attacker.example' } })
  assert.equal(getPasskeyConfig(request, {}).origin, origin)
})

test('Passkey supports multiple concurrent devices with authenticated list, rename, and delete', async () => {
  const first = fixture(), second = fixture()
  const [opt1, opt2] = await Promise.all([
    call(passkey, { action: 'generateRegistrationOptions', data: { username: 'admin', token: env.ADMIN_TOKEN, label: 'MacBook' } }),
    call(passkey, { action: 'generateRegistrationOptions', data: { username: 'admin', token: env.ADMIN_TOKEN, label: 'YubiKey' } })
  ])
  const [res1, res2] = await Promise.all([
    call(passkey, { action: 'verifyRegistration', data: { challengeId: opt1.data.challengeId, response: registrationResponse(first, opt1.data.options.challenge) } }),
    call(passkey, { action: 'verifyRegistration', data: { challengeId: opt2.data.challengeId, response: registrationResponse(second, opt2.data.options.challenge) } })
  ])
  assert.equal(res1.code, 0)
  assert.equal(res2.code, 0)

  assert.equal((await call(passkey, { action: 'listCredentials', data: { username: 'admin' } })).code, 1000)
  const listed = await call(passkey, { action: 'listCredentials', data: { username: 'admin' } }, adminHeaders())
  assert.equal(listed.code, 0)
  assert.equal(listed.data.length, 2)

  const renamed = await call(passkey, {
    action: 'renameCredential',
    data: { username: 'admin', credentialId: first.id, label: 'Work Mac' }
  }, adminHeaders())
  assert.equal(renamed.code, 0)
  assert.equal(credentials.get(first.id).label, 'Work Mac')

  const deleted = await call(passkey, {
    action: 'deleteCredential',
    data: { username: 'admin', credentialId: second.id }
  }, adminHeaders())
  assert.equal(deleted.code, 0)
  assert.equal(credentials.size, 1)
})

test('counter targets, values, batch limits, prototype keys, and domain allowlist are strictly validated', async () => {
  // Invalid targets & counts fail before writes
  rpcWrites = []
  for (const invalidTarget of ['', '   ', 'a'.repeat(2049), null]) {
    assert.equal((await call(counter, { action: 'inc', target: invalidTarget })).code, 1000)
    assert.equal((await call(counter, { action: 'set', target: invalidTarget, value: 1 }, adminHeaders())).code, 1000)
  }
  for (const invalidCount of [-1, 1.5, 'abc', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await call(counter, { action: 'set', target: 'page', value: invalidCount }, adminHeaders())).code, 1000)
  }
  assert.equal((await call(counter, {
    action: 'batch_inc',
    requests: Array.from({ length: 101 }, (_, i) => ({ target: `k-${i}` }))
  })).code, 1000)
  assert.deepEqual(rpcWrites, [])

  // Prototype keys behave as ordinary keys
  assert.equal((await call(counter, { action: 'inc', target: '__proto__' })).code, 0)
  assert.equal(counters.get(encodeKey('__proto__')).time, 1)
  assert.equal(decodeKey(encodeKey('__proto__')), '__proto__')

  // Domain normalization & wildcard / bare-hostname boundaries
  assert.deepEqual(
    normalizeAllowedDomains(['https://Example.com/', '*.Blog.Example.com', 'Mintimate.cn']),
    ['https://example.com', '*.blog.example.com', 'mintimate.cn']
  )
  assert.throws(() => normalizeAllowedDomains(['https://example.com/path']))
  assert.throws(() => normalizeAllowedDomains(['mintimate.cn/path']))
  assert.equal(isCounterOriginAllowed('https://sub.example.com', ['*.example.com']), true)
  assert.equal(isCounterOriginAllowed('https://example.com', ['*.example.com']), false)
  assert.equal(isCounterOriginAllowed('https://mintimate.cn', ['*.mintimate.cn', 'mintimate.cn']), true)
  assert.equal(isCounterOriginAllowed('https://blog.mintimate.cn', ['*.mintimate.cn', 'mintimate.cn']), true)
  assert.equal(isCounterOriginAllowed('https://evil-mintimate.cn', ['*.mintimate.cn', 'mintimate.cn']), false)
  assert.equal(isCounterOriginAllowed('https://evil-example.com', ['*.example.com']), false)
  assert.equal(isCounterOriginAllowed('https://example.com:8443', ['https://example.com']), false)
  assert.equal(isCounterOriginAllowed('https://example.com:8443', ['https://example.com:8443']), true)
})
