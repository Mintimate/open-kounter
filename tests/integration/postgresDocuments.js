import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

import { createAuthStore } from '../../cloud-functions/api/_authStore.js'
import { createPostgresRpc } from '../../cloud-functions/api/_postgresRpc.js'
import * as doc from '../../cloud-functions/api/_blobStore.js'
import { onRequest as auth } from '../../cloud-functions/api/auth.js'
import { onRequest as init } from '../../cloud-functions/api/init.js'
import { onRequest as passkey } from '../../cloud-functions/api/passkey.js'
import { onRequest as cleanup } from '../../cloud-functions/api/maintenance/challenges.js'
import { onRequest as migrate } from '../../cloud-functions/api/maintenance/storage.js'
import { onRequest as oidcLogin } from '../../cloud-functions/api/oidc/login.js'
import { onRequest as oidcCallback } from '../../cloud-functions/api/oidc/callback.js'
import { onRequest as oidcStatus } from '../../cloud-functions/api/oidc/status.js'
import { assertionResponse, fixture, origin, registrationResponse } from '../fixtures/passkey.js'

async function post(handler, env, body, headers = {}) {
  const request = new Request(origin + '/api/test', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
  })
  const response = await handler({ env, request })
  return response.json()
}

export async function testDocumentStorage(t, env, blob) {
  const authStore = createAuthStore({ env })
  const admin = { Authorization: 'Bearer ' + env.ADMIN_TOKEN }

  await t.test('initialization persists the token and existing configuration in PostgreSQL system_config', async () => {
    const token = randomUUID()
    const persisted = { ...env }
    delete persisted.ADMIN_TOKEN
    const before = await authStore.getState()
    assert.equal((await post(init, persisted, { token })).code, 0)
    assert.equal((await post(init, persisted, { token: randomUUID() })).code, 1000)
    assert.equal((await post(auth, persisted, { token })).code, 0)
    assert.equal((await post(auth, persisted, { token: randomUUID() })).code, 1000)
    const after = await authStore.getState()
    assert.equal(after.token, token)
    assert.deepEqual(after.allowedDomains, before.allowedDomains)
  })

  await t.test('multi-device Passkey ceremonies persist relational credentials, monotonic counters, rename/delete, and one-time claim receipts', async () => {
    const f1 = fixture()
    const f2 = fixture()
    for (const [idx, f] of [f1, f2].entries()) {
      const options = await post(passkey, env, {
        action: 'generateRegistrationOptions',
        data: { username: 'admin', label: `Key ${idx + 1}`, token: env.ADMIN_TOKEN }
      })
      assert.equal(options.code, 0)
      const registration = registrationResponse(f, options.data.options.challenge)
      assert.equal((await post(passkey, env, {
        action: 'verifyRegistration',
        data: { challengeId: options.data.challengeId, response: registration }
      })).code, 0)
    }

    const listed = await post(passkey, env, { action: 'listCredentials', data: { username: 'admin' } }, admin)
    assert.equal(listed.code, 0)
    assert.equal(listed.data.length, 2)

    const login = await post(passkey, env, { action: 'generateAuthenticationOptions', data: { username: 'admin' } })
    assert.equal(login.code, 0)
    const response = assertionResponse(f1, login.data.options.challenge)
    const assertion = { action: 'verifyAuthentication', data: { challengeId: login.data.challengeId, response } }
    const results = await Promise.all(Array.from({ length: 6 }, () => post(passkey, env, assertion)))
    assert.equal(results.filter(r => r.code === 0).length, 1)
    assert.equal((await authStore.getPasskeyCredentialForVerify(f1.id)).counter, 1)
    assert.equal(await authStore.peekEphemeral('passkey_challenge', login.data.challengeId), null)

    assert.equal((await post(passkey, env, {
      action: 'renameCredential',
      data: { username: 'admin', credentialId: f2.id, label: 'Security Key' }
    }, admin)).code, 0)
    assert.equal((await authStore.getPasskeyCredentialForVerify(f2.id)).label, 'Security Key')

    assert.equal((await post(passkey, env, {
      action: 'deleteCredential',
      data: { username: 'admin', credentialId: f2.id }
    }, admin)).code, 0)
    assert.equal((await authStore.getPasskeyStatus('admin')).count, 1)
  })

  await t.test('OIDC bind, multi-identity list, login, one-time session exchange, and targeted unbind use PostgreSQL relational tables', async t => {
    const issuer = 'https://' + randomUUID() + '.example'
    const config = { ...env, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: randomUUID(), OIDC_CLIENT_SECRET: randomUUID(), OIDC_REDIRECT_URI: origin + '/api/oidc/callback' }
    const pgFetch = globalThis.fetch
    const pair = await generateKeyPair('RS256')
    const jwk = { ...await exportJWK(pair.publicKey), kid: 'test', alg: 'RS256' }
    let pending
    let currentSub = 'postgres-test-1'
    let tokenCalls = 0
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const href = String(url)
      if (!href.startsWith(issuer + '/')) return pgFetch(url, options)
      if (href.endsWith('/.well-known/openid-configuration')) return Response.json({
        issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', jwks_uri: issuer + '/jwks'
      })
      if (href.endsWith('/jwks')) return Response.json({ keys: [jwk] })
      assert.equal(href, issuer + '/token')
      tokenCalls++
      assert.equal(new URLSearchParams(options.body).get('code_verifier'), pending.codeVerifier)
      const signed = await new SignJWT({ sub: currentSub, email: `${currentSub}@example.com`, nonce: pending.nonce })
        .setProtectedHeader({ alg: 'RS256', kid: 'test' }).setIssuer(issuer).setAudience(config.OIDC_CLIENT_ID)
        .setIssuedAt().setExpirationTime('1m').sign(pair.privateKey)
      return Response.json({ id_token: signed })
    })
    async function start(mode) {
      const request = mode === 'login' ? new Request(origin + '/api/oidc/login?mode=login')
        : new Request(origin + '/api/oidc/login', { method: 'POST', headers: { ...admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) })
      const response = await oidcLogin({ env: config, request })
      const location = mode === 'login' ? response.headers.get('location') : (await response.json()).data.authorizationUrl
      const stateId = new URL(location).searchParams.get('state')
      pending = await authStore.peekEphemeral('oidc_state', stateId)
      const url = origin + '/api/oidc/callback?code=test&state=' + pending.state
      const cookie = response.headers.get('set-cookie').split(';')[0]
      const callback = () => oidcCallback({ env: config, request: new Request(url, { headers: { Cookie: cookie } }) })
      const result = new URL((await callback()).headers.get('location'))
      assert.equal(await authStore.peekEphemeral('oidc_state', stateId), null)
      return { result, callback }
    }
    assert.equal((await start('bind')).result.searchParams.get('oidc_bound'), 'true')
    currentSub = 'postgres-test-2'
    assert.equal((await start('bind')).result.searchParams.get('oidc_bound'), 'true')

    const status = await post(oidcStatus, config, { action: 'get_status' }, admin)
    assert.equal(status.data.identities.length, 2)

    const { result, callback } = await start('login')
    const session = result.searchParams.get('oidc_session')
    assert.ok(session)
    await callback()
    assert.equal(tokenCalls, 3)
    const body = { action: 'oidc_verify', oidcSession: session }
    const exchanges = await Promise.all(Array.from({ length: 5 }, () => post(auth, config, body)))
    assert.equal(exchanges.filter(r => r.code === 0).length, 1)
    assert.equal(await authStore.peekEphemeral('oidc_session', session), null)

    await post(oidcStatus, config, { action: 'unbind', issuer, sub: 'postgres-test-1' }, admin)
    const afterUnbind = await post(oidcStatus, config, { action: 'get_status' }, admin)
    assert.equal(afterUnbind.data.identities.length, 1)
  })

  await t.test('challenge cleanup batches expired unconsumed challenges while leaving grants and consumed receipts intact', async () => {
    const expired = Date.now() - 120_000
    const fresh = Date.now() + 120_000
    const ids = Array.from({ length: 105 }, (_, i) => 'pg-ch-' + String(i).padStart(3, '0'))
    await Promise.all(ids.map((id, i) =>
      authStore.putEphemeral('passkey_challenge', id, { challenge: id, expiresAt: i === 0 ? fresh : expired }, 1000)
    ))
    const grantId = randomUUID()
    await authStore.putEphemeral('passkey_management', grantId, { userId: 'u1', verificationVersion: 1, expiresAt: fresh }, 1000)

    const first = (await post(cleanup, env, {}, admin)).data
    assert.equal(first.hasMore, true)
    const second = (await post(cleanup, env, {}, admin)).data
    assert.equal(second.hasMore, false)
    assert.equal(first.deleted + second.deleted, 104)
    assert.ok(await authStore.peekEphemeral('passkey_challenge', ids[0]))
    assert.ok(await authStore.peekEphemeral('passkey_management', grantId))
  })

  await t.test('authenticated maintenance imports and verifies all Blob records in relational tables', async () => {
    const migrationEnv = { ...env, OPEN_KOUNTER_MIGRATION_KEY: randomUUID(), OPEN_KOUNTER_STORAGE_MAINTENANCE: '1' }
    const headers = { Authorization: 'Bearer ' + migrationEnv.OPEN_KOUNTER_MIGRATION_KEY }
    const userId = 'YWJjZGVmZ2hpamtsbW5vcA'
    const credId = 'Y3JlZC1t'
    const sessionId = randomUUID()
    const receiptId = randomUUID()
    const state = {
      token: randomUUID(),
      allowedDomains: ['https://site.example'],
      initializedAt: 10,
      updatedAt: 20,
      oidc: { issuer: 'https://idp.example', sub: 'owner', email: 'owner@example.com', name: 'Owner', boundAt: 15 }
    }

    blob.data.clear()
    blob.data.set(doc.SYSTEM_STATE_KEY, state)
    blob.data.set(doc.challengeCleanupStateKey(), { cursor: { page: 'opaque-blob-page' }, updatedAt: 3 })
    blob.data.set(doc.passkeyUserKey(userId), { id: userId, username: 'admin', credentialIds: [credId], createdAt: 5, updatedAt: 6 })
    blob.data.set(doc.passkeyCredentialKey(credId), {
      id: credId, userId, webAuthnUserID: userId, label: 'Migrated Key', publicKey: 'test-key',
      publicKeyFormat: 'cose', counter: 4, transports: ['internal'], deviceType: 'multiDevice', backedUp: true, createdAt: 5
    })
    blob.data.set(doc.oidcSessionKey(sessionId), { expiresAt: 50, sub: 'owner', createdAt: 10 })
    blob.data.set(doc.consumedDocumentKey(doc.oidcSessionKey(receiptId)), { consumedAt: 1, expiresAt: 20 })
    blob.data.set(doc.COUNTERS_DOC_KEY, {
      version: '2.1',
      items: { a: { time: 9, created_at: 3, updated_at: 4 } },
      daily: { '2026-05-12': { sitePv: 9, siteUv: 8, pageViews: 7 } }
    })

    const sourceCall = body => blob.sourceOnly(() => post(migrate, migrationEnv, body, headers))
    assert.equal((await post(migrate, migrationEnv, { action: 'plan' })).code, 1000)

    const plan = (await sourceCall({ action: 'plan' })).data
    assert.equal(plan.source.counterCount, 1)
    assert.equal(plan.source.oidcCount, 1)
    assert.equal(plan.source.passkeyCount, 1)
    assert.equal(plan.source.ephemeralCount, 2)

    const applied = await sourceCall({
      action: 'apply',
      expectedSource: plan.source.fingerprint,
      expectedDestination: plan.destination.fingerprint
    })
    assert.equal(applied.code, 0, applied.message)
    assert.equal(applied.data.verified, true)
    assert.equal((await sourceCall({ action: 'verify' })).data.verified, true)

    const rpc = createPostgresRpc(env, 'open_kounter_migrate_v1')
    const afterPlan = await rpc('plan')
    assert.notEqual(afterPlan.fingerprint, plan.destination.fingerprint)

    const exported = await rpc('export')
    assert.deepEqual(exported.plan, afterPlan)
    assert.equal(exported.snapshot.system.token, state.token)
    assert.equal(exported.snapshot.passkeyCredentials[0].label, 'Migrated Key')
    assert.equal(exported.snapshot.records[0].time, 9)
    assert.equal(exported.snapshot.ephemeralTokens.length, 2)
    await assert.rejects(rpc('apply', { ...exported.snapshot, expectedFingerprint: plan.destination.fingerprint }))
    assert.deepEqual(await rpc('export'), exported)

    // An error in the final group of rows must also undo the preceding counter,
    // system, OIDC and Passkey changes and leave the snapshot fingerprint intact.
    const corrupted = structuredClone(exported.snapshot)
    corrupted.records[0].time += 1
    corrupted.system.token = randomUUID()
    corrupted.oidcIdentities = []
    corrupted.passkeyCredentials = []
    corrupted.ephemeralTokens[0].kind = 'unknown-kind'
    await assert.rejects(rpc('apply', { ...corrupted, expectedFingerprint: afterPlan.fingerprint }))
    assert.deepEqual(await rpc('export'), exported)
  })
}
