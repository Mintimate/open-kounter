import { PreconditionFailedError } from '@edgeone/pages-blob'

import {
  consumeTransientJson,
  createOpenKounterStore,
  deleteJson,
  legacyMigrationLockKey,
  loadSystemState,
  oidcSessionKey,
  oidcStateKey,
  passkeyChallengeKey,
  passkeyCredentialKey,
  passkeyManagementTokenKey,
  passkeyUserKey,
  passkeyUserLockKey,
  readJson,
  updateSystemState,
  withBlobLock,
  writeJson
} from './_blobStore.js'
import { cleanupExpiredChallenges as cleanupBlobChallenges } from './_challengeCleanup.js'
import { createPostgresAuthStore } from './_postgresAuthStore.js'
import { storageMode } from './_postgresRpc.js'

const MAX_PASSKEYS_PER_USER = 20

export async function derivePasskeyUserId(username) {
  const source = new TextEncoder().encode(`open-kounter-passkey:${username}`)
  const digest = await crypto.subtle.digest('SHA-256', source)
  return Buffer.from(digest).toString('base64url')
}

export function extractOidcIdentities(state) {
  const list = []
  const seen = new Set()
  const candidates = [
    ...(Array.isArray(state?.oidcIdentities) ? state.oidcIdentities : []),
    ...(state?.oidc && typeof state.oidc === 'object' ? [state.oidc] : [])
  ]
  for (const item of candidates) {
    if (!item || typeof item.issuer !== 'string' || !item.issuer || typeof item.sub !== 'string' || !item.sub) {
      continue
    }
    const key = JSON.stringify([item.issuer, item.sub])
    if (seen.has(key)) continue
    seen.add(key)
    list.push({
      issuer: item.issuer,
      sub: item.sub,
      email: typeof item.email === 'string' ? item.email : '',
      name: typeof item.name === 'string' ? item.name : '',
      boundAt: Number.isSafeInteger(item.boundAt) && item.boundAt >= 0 ? item.boundAt : 0
    })
  }
  return list.sort((a, b) => (b.boundAt - a.boundAt) || a.issuer.localeCompare(b.issuer) || a.sub.localeCompare(b.sub))
}

function ephemeralBlobKey(kind, id) {
  switch (kind) {
    case 'passkey_challenge': return passkeyChallengeKey(id)
    case 'passkey_management': return passkeyManagementTokenKey(id)
    case 'oidc_state': return oidcStateKey(id)
    case 'oidc_session': return oidcSessionKey(id)
    default: throw new Error('Invalid ephemeral token kind')
  }
}

async function updateBlobPasskeyUser(store, userId, updater) {
  return withBlobLock(store, passkeyUserLockKey(userId), async () => {
    let current = await readJson(store, passkeyUserKey(userId))
    if (current === null) {
      current = await readJson(store, passkeyUserKey(userId))
    }
    const next = await updater(current)
    if (next) {
      const sanitized = { ...next }
      delete sanitized.token
      await writeJson(store, passkeyUserKey(userId), sanitized, { onlyIfNew: current === null })
      return sanitized
    }
    return next
  })
}

async function clearBlobLegacyChallengeRef(store, userId, challengeId) {
  if (!userId) return
  const current = await readJson(store, passkeyUserKey(userId))
  if (current?.currentChallengeId !== challengeId) return
  await updateBlobPasskeyUser(store, userId, (user) => {
    if (!user || user.currentChallengeId !== challengeId) return null
    const next = { ...user }
    delete next.currentChallengeId
    return next
  })
}

export function createBlobAuthStore(env, existingBlobStore = null) {
  let rawStore = existingBlobStore
  const getBlobStore = () => (rawStore ??= createOpenKounterStore(env))

  return {
    mode: 'blob',
    get rawBlobStore() {
      return getBlobStore()
    },

    async getState() {
      const state = await loadSystemState(getBlobStore())
      const oidcIdentities = extractOidcIdentities(state)
      return {
        ...state,
        oidcIdentities,
        ...(oidcIdentities[0] ? { oidc: oidcIdentities[0] } : {})
      }
    },

    async initToken({ token, envAdminToken = null }) {
      const store = getBlobStore()
      let status = 'initialized'
      try {
        await updateSystemState(store, (current) => {
          if (current.token) {
            if (envAdminToken && current.token !== envAdminToken) {
              status = 'synced'
              return {
                ...current,
                token: envAdminToken,
                initializedAt: current.initializedAt || Date.now(),
                updatedAt: Date.now()
              }
            }
            status = 'already_initialized'
            throw new Error('Already initialized')
          }
          return {
            ...current,
            token,
            initializedAt: current.initializedAt || Date.now(),
            updatedAt: Date.now()
          }
        })
      } catch (error) {
        if (error?.message === 'Already initialized') return { status: 'already_initialized' }
        throw error
      }
      return { status }
    },

    async syncAdminToken(token) {
      await updateSystemState(getBlobStore(), (current) => ({
        ...current,
        token,
        initializedAt: current.initializedAt || Date.now(),
        updatedAt: Date.now()
      }))
    },

    async updateToken(newToken) {
      await updateSystemState(getBlobStore(), (current) => ({
        ...current,
        token: newToken,
        initializedAt: current.initializedAt || Date.now(),
        updatedAt: Date.now()
      }))
    },

    async setAllowedDomains(allowedDomains) {
      const state = await updateSystemState(getBlobStore(), current => ({
        ...current,
        allowedDomains,
        updatedAt: Date.now()
      }))
      return state.allowedDomains
    },

    async bindOidcIdentity({ issuer, sub, email = '', name = '' }) {
      const boundAt = Date.now()
      const identity = { issuer, sub, email, name, boundAt }
      await updateSystemState(getBlobStore(), (current) => {
        const filtered = extractOidcIdentities(current)
          .filter((item) => !(item.issuer === issuer && item.sub === sub))
        const oidcIdentities = [identity, ...filtered]
        return {
          ...current,
          oidc: oidcIdentities[0],
          oidcIdentities,
          updatedAt: boundAt
        }
      })
      return identity
    },

    async unbindOidcIdentity({ issuer = null, sub = null } = {}) {
      let deleted = 0
      await updateSystemState(getBlobStore(), (current) => {
        const before = extractOidcIdentities(current)
        const remaining = issuer && sub
          ? before.filter((item) => !(item.issuer === issuer && item.sub === sub))
          : []
        deleted = before.length - remaining.length
        const next = { ...current, updatedAt: Date.now() }
        if (remaining.length > 0) {
          next.oidc = remaining[0]
          next.oidcIdentities = remaining
        } else {
          delete next.oidc
          delete next.oidcIdentities
        }
        return next
      })
      return deleted
    },

    async getPasskeyStatus(username) {
      const { credentials } = await this.listPasskeyCredentials(username)
      return { enabled: credentials.length > 0, count: credentials.length }
    },

    async preparePasskeyRegistration(username) {
      const store = getBlobStore()
      const userId = await derivePasskeyUserId(username)
      await updateBlobPasskeyUser(store, userId, (current) => ({
        ...(current || { id: userId, credentialIds: [], createdAt: Date.now() }),
        id: userId,
        username,
        updatedAt: Date.now()
      }))
      return this.listPasskeyCredentials(username)
    },

    async listPasskeyCredentials(username) {
      const store = getBlobStore()
      const userId = await derivePasskeyUserId(username)
      const user = await readJson(store, passkeyUserKey(userId))
      if (!user || !Array.isArray(user.credentialIds)) {
        return { userId: null, credentials: [] }
      }
      const rows = await Promise.all(user.credentialIds.map((id) => readJson(store, passkeyCredentialKey(id))))
      const credentials = rows.filter(Boolean).map((cred, index) => ({
        id: cred.id,
        userId: cred.userId || userId,
        webAuthnUserID: cred.webAuthnUserID || user.id || userId,
        label: typeof cred.label === 'string' && cred.label.trim() ? cred.label.trim() : `Passkey ${index + 1}`,
        deviceType: cred.deviceType || 'singleDevice',
        backedUp: Boolean(cred.backedUp),
        transports: Array.isArray(cred.transports) ? cred.transports : [],
        createdAt: Number(cred.createdAt) || 0,
        lastUsedAt: Number(cred.lastUsedAt) || null
      }))
      return { userId: user.id || userId, credentials }
    },

    async registerPasskeyCredential({ userId, username, credential }) {
      const store = getBlobStore()
      let assignedLabel = ''
      await updateBlobPasskeyUser(store, userId, async (current) => {
        const existingCred = await readJson(store, passkeyCredentialKey(credential.id))
        if (existingCred && existingCred.userId !== userId) {
          throw new Error('Credential already registered')
        }
        const currentIds = Array.isArray(current?.credentialIds) ? current.credentialIds : []
        const alreadyOwned = currentIds.includes(credential.id)
        if (!alreadyOwned && currentIds.length >= MAX_PASSKEYS_PER_USER) {
          throw new Error('Maximum Passkey limit reached')
        }
        const trimmedLabel = typeof credential.label === 'string' ? credential.label.trim() : ''
        if (trimmedLabel.length > 64) throw new Error('Passkey label is too long')
        assignedLabel = trimmedLabel || existingCred?.label || `Passkey ${currentIds.length + 1}`

        await writeJson(store, passkeyCredentialKey(credential.id), {
          id: credential.id,
          publicKey: credential.publicKey,
          publicKeyFormat: credential.publicKeyFormat || 'cose',
          counter: credential.counter,
          transports: Array.isArray(credential.transports) ? credential.transports : [],
          deviceType: credential.deviceType || 'singleDevice',
          backedUp: Boolean(credential.backedUp),
          label: assignedLabel,
          userId,
          webAuthnUserID: credential.webAuthnUserID,
          createdAt: existingCred?.createdAt || Date.now(),
          ...(existingCred?.lastUsedAt ? { lastUsedAt: existingCred.lastUsedAt } : {})
        }, { onlyIfNew: !existingCred })

        return {
          ...(current || { id: userId, createdAt: Date.now() }),
          id: userId,
          username,
          credentialIds: alreadyOwned ? currentIds : [...currentIds, credential.id],
          updatedAt: Date.now()
        }
      })
      return { credentialId: credential.id, label: assignedLabel }
    },

    async getPasskeyCredentialForVerify(credentialId) {
      const store = getBlobStore()
      const credential = await readJson(store, passkeyCredentialKey(credentialId))
      if (!credential || !credential.userId) return null
      const user = await readJson(store, passkeyUserKey(credential.userId))
      if (!user || !Array.isArray(user.credentialIds) || !user.credentialIds.includes(credential.id)) {
        return null
      }
      return {
        ...credential,
        username: user.username || 'admin',
        webAuthnUserID: credential.webAuthnUserID || user.id
      }
    },

    async commitPasskeyCounter({ credentialId, userId, newCounter, publicKey, publicKeyFormat, deviceType, backedUp }) {
      const store = getBlobStore()
      return withBlobLock(store, passkeyUserLockKey(userId), async () => {
        const credential = await readJson(store, passkeyCredentialKey(credentialId))
        const user = await readJson(store, passkeyUserKey(userId))
        if (!credential || credential.userId !== userId || !user?.credentialIds?.includes(credentialId)) {
          return false
        }
        const currentCounter = credential.counter ?? 0
        if (!(newCounter > currentCounter || (newCounter === 0 && currentCounter === 0))) {
          return false
        }
        await writeJson(store, passkeyCredentialKey(credentialId), {
          ...credential,
          publicKey,
          publicKeyFormat: publicKeyFormat || 'cose',
          counter: newCounter,
          deviceType: deviceType || credential.deviceType,
          backedUp: Boolean(backedUp),
          lastUsedAt: Date.now()
        })
        return true
      })
    },

    async renamePasskeyCredential({ username, credentialId, label }) {
      const trimmed = typeof label === 'string' ? label.trim() : ''
      if (!trimmed || trimmed.length > 64) throw new Error('Invalid Passkey label')
      const store = getBlobStore()
      const userId = await derivePasskeyUserId(username)
      let updated = false
      await updateBlobPasskeyUser(store, userId, async (user) => {
        if (!user || !Array.isArray(user.credentialIds) || !user.credentialIds.includes(credentialId)) {
          return null
        }
        const credential = await readJson(store, passkeyCredentialKey(credentialId))
        if (!credential || credential.userId !== userId) return null
        await writeJson(store, passkeyCredentialKey(credentialId), { ...credential, label: trimmed })
        updated = true
        return { ...user, updatedAt: Date.now() }
      })
      return updated
    },

    async deletePasskeyCredential({ username, credentialId }) {
      const store = getBlobStore()
      const userId = await derivePasskeyUserId(username)
      let removed = false
      await updateBlobPasskeyUser(store, userId, async (user) => {
        if (!user || !Array.isArray(user.credentialIds) || !user.credentialIds.includes(credentialId)) {
          return null
        }
        const credential = await readJson(store, passkeyCredentialKey(credentialId))
        if (!credential || credential.userId !== userId) return null
        await deleteJson(store, passkeyCredentialKey(credentialId))
        removed = true
        return {
          ...user,
          credentialIds: user.credentialIds.filter((id) => id !== credentialId),
          updatedAt: Date.now()
        }
      })
      return removed
    },

    async putEphemeral(kind, id, data, ttlMs) {
      const key = ephemeralBlobKey(kind, id)
      const createdAt = Date.now()
      const expiresAt = Number.isFinite(data?.expiresAt) ? Math.trunc(data.expiresAt) : createdAt + ttlMs
      try {
        await writeJson(getBlobStore(), key, { ...data, createdAt, expiresAt }, { onlyIfNew: true })
        return true
      } catch (error) {
        if (error instanceof PreconditionFailedError) return false
        throw error
      }
    },

    async peekEphemeral(kind, id) {
      const key = ephemeralBlobKey(kind, id)
      const value = await readJson(getBlobStore(), key)
      if (!value || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now()) return null
      return value
    },

    async consumeEphemeral(kind, id) {
      const store = getBlobStore()
      const key = ephemeralBlobKey(kind, id)
      const data = await consumeTransientJson(store, key)
      if (data && kind === 'passkey_challenge') {
        await clearBlobLegacyChallengeRef(store, data.userId, id)
      }
      return data
    },

    async cancelEphemeral(kind, id) {
      const store = getBlobStore()
      const key = ephemeralBlobKey(kind, id)
      if (kind !== 'passkey_challenge') {
        const current = await readJson(store, key)
        if (current) await deleteJson(store, key)
        return
      }
      await withBlobLock(store, legacyMigrationLockKey(), async () => {
        const challenge = await readJson(store, key)
        if (!challenge) return
        if (!Number.isFinite(challenge.expiresAt)) throw new Error('Invalid challenge expiry')
        const consumed = challenge.expiresAt > Date.now() && await this.consumeEphemeral(kind, id)
        if (!consumed) {
          await deleteJson(store, key)
          await clearBlobLegacyChallengeRef(store, challenge.userId, id)
        }
      })
    },

    async cleanupExpiredChallenges() {
      return cleanupBlobChallenges(getBlobStore())
    }
  }
}

export function createAuthStore(context, existingBlobStore = null) {
  if (context.env?.OPEN_KOUNTER_STORAGE_MAINTENANCE === '1') {
    throw new Error('存储迁移维护中，请稍后重试')
  }
  return storageMode(context.env) === 'postgresql'
    ? createPostgresAuthStore(context.env)
    : createBlobAuthStore(context.env, existingBlobStore)
}
