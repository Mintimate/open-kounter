import {
  deleteJson,
  getStoragePrefixes,
  legacyMigrationLockKey,
  passkeyChallengeKey,
  passkeyCredentialKey,
  passkeyManagementTokenKey,
  passkeyUserKey,
  updateSystemState,
  validateCounterImport,
  withBlobLock,
  writeJson
} from './_blobStore.js'

import { createPostgresAuthStore } from './_postgresAuthStore.js'
import { storageMode } from './_postgresRpc.js'
import { createCounterStore } from './_counterStore.js'
import { sanitizeLegacyEphemeral } from './_authTokens.js'

const LEGACY_CHALLENGE_TTL_MS = 5 * 60 * 1000
const LEGACY_MANAGEMENT_TOKEN_TTL_MS = 5 * 60 * 1000

export async function migrateFromLegacy(request, env, store, token, options) {
  const bundle = await fetchLegacyBundle(request, token)
  return importLegacyBundle(store, env, bundle, options)
}

export async function fetchLegacyBundle(request, token) {
  const url = new URL(request.url)
  const response = await fetch(`${url.origin}/legacy-api/migrate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      action: 'export_all',
      token
    })
  })

  const rawBody = await response.text()
  let payload
  try {
    payload = JSON.parse(rawBody)
  } catch {
    throw new Error(rawBody || `Legacy migration request failed with status ${response.status}`)
  }

  if (payload.code !== 0) {
    throw new Error(payload.message || rawBody || 'Legacy migration failed')
  }

  return payload.data
}

export async function importLegacyBundle(storeOrAuth, env, bundle, options = {}) {
  validateCounterImport(bundle?.counters)
  if (storageMode(env) === 'postgresql') {
    const authStore = storeOrAuth?.mode === 'postgresql' ? storeOrAuth : createPostgresAuthStore(env)
    return authStore.importLegacy(bundle, options)
  }
  const store = storeOrAuth?.rawBlobStore ?? storeOrAuth
  return withBlobLock(store, legacyMigrationLockKey(), async () => {
    const counters = bundle?.counters && typeof bundle.counters === 'object' ? bundle.counters : {}
    const passkey = bundle?.passkey && typeof bundle.passkey === 'object' ? bundle.passkey : {}
    const users = passkey.users && typeof passkey.users === 'object' ? passkey.users : {}
    const credentials = passkey.credentials && typeof passkey.credentials === 'object' ? passkey.credentials : {}
    const challenges = passkey.challenges && typeof passkey.challenges === 'object' ? passkey.challenges : {}
    const managementTokens = passkey.managementTokens && typeof passkey.managementTokens === 'object' ? passkey.managementTokens : {}

    const now = Date.now()
    await updateSystemState(store, (currentState) => {
      if (options.requireUninitialized && (currentState.token || env.ADMIN_TOKEN)) {
        throw new Error('Already initialized')
      }
      return {
        ...currentState,
        token: env.ADMIN_TOKEN || bundle?.system?.token || currentState.token || null,
        allowedDomains: Array.isArray(bundle?.system?.allowedDomains) ? bundle.system.allowedDomains : [],
        initializedAt: currentState.initializedAt || now,
        updatedAt: now,
        version: '2.0'
      }
    })

    await createCounterStore(store, env).replace(counters)
    const prefixes = getStoragePrefixes()
    const [deletedUsers, deletedCredentials, deletedChallenges, deletedManagementTokens] = await Promise.all([
      deletePrefix(store, prefixes.passkeyUsers),
      deletePrefix(store, prefixes.passkeyCredentials),
      deletePrefix(store, prefixes.passkeyChallenges),
      deletePrefix(store, prefixes.passkeyManagementTokens)
    ])

    await Promise.all(Object.entries(users).map(([userId, value]) => {
      const sanitized = { ...value, id: value?.id || userId }
      delete sanitized.token
      return writeJson(store, passkeyUserKey(userId), sanitized)
    }))
    await Promise.all(Object.entries(credentials).map(([credentialId, value]) => writeJson(store, passkeyCredentialKey(credentialId), value)))

    let importedChallenges = 0
    for (const [challengeId, value] of Object.entries(challenges)) {
      const expiresAt = Number(value?.expiresAt) || ((Number(value?.createdAt) || now) + LEGACY_CHALLENGE_TTL_MS)
      if (expiresAt > now) {
        const sanitized = sanitizeLegacyEphemeral('passkey_challenge', { ...value, expiresAt })
        await writeJson(store, passkeyChallengeKey(challengeId), sanitized)
        importedChallenges++
      }
    }

    let importedManagementTokens = 0
    for (const [tokenId, value] of Object.entries(managementTokens)) {
      const expiresAt = Number(value?.expiresAt) || ((Number(value?.createdAt) || now) + LEGACY_MANAGEMENT_TOKEN_TTL_MS)
      if (expiresAt > now) {
        const sanitized = sanitizeLegacyEphemeral('passkey_management', { ...value, expiresAt })
        await writeJson(store, passkeyManagementTokenKey(tokenId), sanitized)
        importedManagementTokens++
      }
    }

    return {
      migrated: true,
      importedCounters: Object.keys(counters).length,
      importedUsers: Object.keys(users).length,
      importedCredentials: Object.keys(credentials).length,
      importedChallenges,
      importedManagementTokens,
      deletedCounters: 0,
      deletedUsers,
      deletedCredentials,
      deletedChallenges,
      deletedManagementTokens
    }
  })
}

async function deletePrefix(store, prefix) {
  if (!prefix) throw new Error('Missing migration cleanup prefix')
  const result = await store.list({ prefix, consistency: 'strong' })
  const blobs = result.blobs || []
  await Promise.all(blobs.map(({ key }) => deleteJson(store, key)))
  return blobs.length
}
