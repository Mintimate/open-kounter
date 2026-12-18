import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { fixture, registrationResponse, assertionResponse, origin } from '../fixtures/passkey.js'
import { connect } from '../../server/sql/database.js'
import { httpServer } from '../../server/http.js'
import { SQL_DATABASE } from '../../cloud-functions/api/_postgresRpc.js'
import { createAuthStore } from '../../cloud-functions/api/_authStore.js'
import { createCounterStore } from '../../cloud-functions/api/_counterStore.js'
import { createScheduledCleanupToken } from '../../cloud-functions/api/_scheduledCleanupAuth.js'

let db, env, server, base, counters, auth
before(async () => {
  assert.equal(process.env.DB_NAME, 'ok_integration')
  assert.equal(process.env.DB_HOST, 'db')
  db = await connect(process.env)
  env = { [SQL_DATABASE]: db, ADMIN_TOKEN: randomUUID(), PASSKEY_ORIGIN: origin,
    OPEN_KOUNTER_CLEANUP_SECRET: randomUUID() }
  counters = createCounterStore(env)
  auth = createAuthStore({ env })
  server = httpServer(env).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port
})
after(async () => {
  server?.close()
  await db?.close()
})

async function post(path, body, admin = false) {
  const headers = { 'Content-Type': 'application/json' }
  if (admin) headers.Authorization = 'Bearer ' + env.ADMIN_TOKEN
  const response = await fetch(base + '/api/' + path, { method: 'POST', headers, body: JSON.stringify(body) })
  assert.equal(response.status, 200)
  return response.json()
}

test('HTTP serves only public assets, handles preflight and checks the database', async () => {
  assert.match(await (await fetch(base)).text(), /Open Kounter Admin/)
  for (const path of ['/healthz', '/404', '/favicon.svg', '/api/badge']) {
    assert.equal((await fetch(base + path)).status, 200)
  }
  for (const path of ['/.env', '/server/index.js', '/api/_postgresRpc', '/assets/../package.json']) {
    assert.equal((await fetch(base + path)).status, 404)
  }
  assert.equal((await fetch(base + '/api/counter', { method: 'OPTIONS' })).status, 204)
  assert.equal((await post('auth', { token: env.ADMIN_TOKEN })).code, 0)
  assert.equal((await post('counter', { action: 'export_all' })).code, 1000)
  const inits = await Promise.all(Array.from({ length: 5 }, () => post('init', {})))
  assert.equal(inits.filter(r => r.code === 0).length, 1)
})

test('concurrent duplicate keys, Unicode, safe integer overflow and rollback of daily totals', async () => {
  const requests = ['site-pv', 'site-uv', '__proto__', '__proto__', '路径😀'].map(target => ({ target }))
  const results = await Promise.all(Array.from({ length: 24 }, () => post('counter', { action: 'batch_inc', requests })))
  const times = results.flatMap(r => {
    assert.equal(r.code, 0)
    return [r.data[2].time, r.data[3].time]
  })
  assert.deepEqual(times.sort((a, b) => a - b), Array.from({ length: 48 }, (_, i) => i + 1))
  const key = 'x'.repeat(2047) + '\ud800'
  await counters.set(key, Number.MAX_SAFE_INTEGER)
  await assert.rejects(counters.increment(['site-pv', key]))
  assert.equal((await counters.get(key)).time, Number.MAX_SAFE_INTEGER)
  const { items, daily } = await counters.snapshot()
  assert.equal(items['site-pv'].time, 24)
  assert.equal(items['路径😀'].time, 24)
  assert.deepEqual(Object.values(daily), [{ sitePv: 24, siteUv: 24, pageViews: 72 }])
  assert.equal((await counters.delete([key, key, 'not-there'])).deletedCount, 1)
})

test('backup replacement, origin and ignore policies, failed import restores previous data', async () => {
  const data = { counters: { 'site-pv': 42, '/A': 7, '/a': 12 }, daily: { '2026-12-01': { sitePv: 9 } },
    allowedDomains: ['example.com'], ignoredTargets: ['/ignore'] }
  assert.equal((await post('counter', { action: 'import_all', data }, true)).code, 0)
  const exported = (await post('counter', { action: 'export_all' }, true)).data
  assert.equal(exported.counters['/A'].time, 7)
  assert.equal(exported.counters['/a'].time, 12)
  assert.equal(exported.daily['2026-12-01'].sitePv, 9)
  assert.deepEqual(exported.allowedDomains, data.allowedDomains)
  assert.deepEqual(exported.ignoredTargets, data.ignoredTargets)
  assert.equal((await post('counter', { action: 'inc', target: '/ignore' })).data.ignored, true)
  const blocked = await fetch(base + '/api/counter', {
    method: 'POST', headers: { Origin: 'https://other.example' },
    body: JSON.stringify({ action: 'inc', target: 'site-pv' })
  })
  assert.equal((await blocked.json()).code, 1000)
  const row = { key: '6100', time: 2, created_at: 1, updated_at: 1 }
  await assert.rejects(db.rpc('open_kounter_counters_v1', 'replace', { records: [row, row], daily: {} }))
  assert.equal((await counters.get('site-pv')).time, 42)
  assert.equal((await counters.snapshot()).daily['2026-12-01'].sitePv, 9)
})

test('a second app can initialize against the same volume without resetting data', async t => {
  const second = await connect(process.env)
  t.after(() => second.close())
  const other = createCounterStore({ [SQL_DATABASE]: second })
  assert.equal((await other.get('site-pv')).time, 42)
  await Promise.all([other.increment(['site-pv']), counters.increment(['site-pv'])])
  const response = await fetch(base + '/api/counter?target=site-pv')
  assert.equal((await response.json()).data.time, 44)
})

test('real Passkey registration, concurrent authentication and credential management', async () => {
  const f = fixture()
  const call = (action, data, admin) => post('passkey', { action, data }, admin)
  const { data: register } = await call('generateRegistrationOptions', { username: 'admin', label: '手机' }, true)
  const registration = await call('verifyRegistration', {
    challengeId: register.challengeId, response: registrationResponse(f, register.options.challenge)
  })
  assert.equal(registration.code, 0)
  const { data: challenge } = await call('generateAuthenticationOptions', { username: 'admin' })
  const assertion = { challengeId: challenge.challengeId, response: assertionResponse(f, challenge.options.challenge) }
  const results = await Promise.all([call('verifyAuthentication', assertion), call('verifyAuthentication', assertion)])
  assert.deepEqual(results.map(r => r.code).sort(), [0, 1000])
  assert.equal((await auth.getPasskeyCredentialForVerify(f.id)).counter, 1)
  assert.equal((await call('renameCredential', { credentialId: f.id, label: 'Laptop' }, true)).code, 0)
  assert.equal((await auth.listPasskeyCredentials('admin')).credentials[0].label, 'Laptop')
  assert.equal((await call('deleteCredential', { credentialId: f.id, username: 'admin' }, true)).code, 0)
  assert.equal((await auth.getPasskeyStatus('admin')).count, 0)
})

test('one-time claims, receipts and expired challenge cleanup', async () => {
  const kind = 'passkey_management'
  assert.equal(await auth.putEphemeral(kind, 'id', { userId: 'admin' }, 60000), true)
  const claims = await Promise.all(Array.from({ length: 10 }, () => auth.consumeEphemeral(kind, 'id')))
  assert.equal(claims.filter(Boolean).length, 1)
  await auth.putEphemeral('passkey_challenge', 'stale', {}, -61000)
  const cleanupToken = createScheduledCleanupToken(env.OPEN_KOUNTER_CLEANUP_SECRET)
  const { data } = await post('maintenance/challenges', { cleanupToken })
  assert.equal(data.deleted, 1)
  assert.equal((await auth.getState()).lastChallengeCleanup.source, 'scheduled')
  assert.equal(await auth.putEphemeral(kind, 'id', {}, 60000), false)
})
