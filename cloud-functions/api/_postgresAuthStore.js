import { Buffer } from 'node:buffer'

import { sanitizeLegacyEphemeral } from './_authTokens.js'
import { validateCounterImport } from './_blobStore.js'
import { createPostgresRpc } from './_postgresRpc.js'

const EPHEMERAL_KINDS = new Set(['passkey_challenge', 'passkey_management', 'oidc_state', 'oidc_session'])
const LEGACY_TTL_MS = 5 * 60 * 1000

function checkResponse(valid) {
  if (!valid) throw new Error('Invalid PostgreSQL auth response')
}

function readSafeInt(value) {
  checkResponse(Number.isSafeInteger(value) && value >= 0)
  return value
}

function readOptionalSafeInt(value) {
  if (value === null || value === undefined) return null
  return readSafeInt(value)
}

function normalizeOidcIdentity(item) {
  checkResponse(item && typeof item === 'object' && !Array.isArray(item)
    && typeof item.issuer === 'string' && item.issuer
    && typeof item.sub === 'string' && item.sub)
  return {
    issuer: item.issuer,
    sub: item.sub,
    email: typeof item.email === 'string' ? item.email : '',
    name: typeof item.name === 'string' ? item.name : '',
    boundAt: readSafeInt(item.boundAt)
  }
}

function normalizePasskeyCredential(item) {
  checkResponse(item && typeof item === 'object' && !Array.isArray(item)
    && typeof item.id === 'string' && item.id
    && typeof item.userId === 'string' && item.userId
    && typeof item.webAuthnUserID === 'string' && item.webAuthnUserID)
  return {
    id: item.id,
    userId: item.userId,
    ...(typeof item.username === 'string' ? { username: item.username } : {}),
    webAuthnUserID: item.webAuthnUserID,
    label: typeof item.label === 'string' ? item.label : '',
    ...(typeof item.publicKey === 'string' ? {
      publicKey: item.publicKey,
      publicKeyFormat: typeof item.publicKeyFormat === 'string' && item.publicKeyFormat ? item.publicKeyFormat : 'legacy',
      counter: readSafeInt(item.counter)
    } : {}),
    transports: Array.isArray(item.transports) ? item.transports.filter(item => typeof item === 'string') : [],
    deviceType: typeof item.deviceType === 'string' && item.deviceType ? item.deviceType : 'singleDevice',
    backedUp: Boolean(item.backedUp),
    createdAt: readSafeInt(item.createdAt),
    lastUsedAt: readOptionalSafeInt(item.lastUsedAt)
  }
}

function checkKind(kind) {
  if (!EPHEMERAL_KINDS.has(kind)) throw new Error('Invalid ephemeral token kind')
}

function toSafeTimestamp(value, fallback) {
  const numeric = Number(value)
  return Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : fallback
}

export function createPostgresAuthStore(env) {
  let rpcClient
  const rpc = (...args) => (rpcClient ??= createPostgresRpc(env, 'open_kounter_auth_v1'))(...args)

  return {
    mode: 'postgresql',

    async getState() {
      const raw = await rpc('get_state')
      checkResponse(raw && typeof raw === 'object' && !Array.isArray(raw)
        && (raw.token === null || (typeof raw.token === 'string' && raw.token.length > 0))
        && Array.isArray(raw.allowedDomains) && raw.allowedDomains.every(d => typeof d === 'string')
        && Array.isArray(raw.oidcIdentities))
      const oidcIdentities = raw.oidcIdentities.map(normalizeOidcIdentity)
      const token = raw.token
      return {
        token,
        allowedDomains: raw.allowedDomains,
        initializedAt: token ? readSafeInt(raw.initializedAt) : 0,
        updatedAt: readSafeInt(raw.updatedAt),
        version: typeof raw.version === 'string' && raw.version ? raw.version : '2.0',
        oidcIdentities,
        ...(oidcIdentities[0] ? { oidc: oidcIdentities[0] } : {}),
        passkeyCount: readSafeInt(raw.passkeyCount ?? 0)
      }
    },

    async initToken({ token, envAdminToken = null }) {
      const result = await rpc('init_token', { token, envAdminToken, now: Date.now() })
      checkResponse(result && ['initialized', 'synced', 'already_initialized'].includes(result.status))
      return result
    },

    async syncAdminToken(token) {
      checkResponse(await rpc('sync_admin_token', { token, now: Date.now() }) === true)
    },

    async updateToken(newToken) {
      checkResponse(await rpc('update_token', { newToken, now: Date.now() }) === true)
    },

    async setAllowedDomains(allowedDomains) {
      const saved = await rpc('set_allowed_domains', { allowedDomains, now: Date.now() })
      checkResponse(Array.isArray(saved) && saved.every(d => typeof d === 'string'))
      return saved
    },

    async bindOidcIdentity({ issuer, sub, email = '', name = '' }) {
      return normalizeOidcIdentity(await rpc('bind_oidc', { issuer, sub, email, name, now: Date.now() }))
    },

    async unbindOidcIdentity({ issuer = null, sub = null } = {}) {
      return readSafeInt(await rpc('unbind_oidc', { issuer, sub, now: Date.now() }))
    },

    async getPasskeyStatus(username) {
      const data = await rpc('passkey_status', { username })
      checkResponse(data && typeof data.enabled === 'boolean')
      const count = readSafeInt(data.count)
      checkResponse(data.enabled === (count > 0))
      return { enabled: data.enabled, count }
    },

    async preparePasskeyRegistration(username) {
      return this.listPasskeyCredentials(username)
    },

    async listPasskeyCredentials(username) {
      const data = await rpc('passkey_list', { username })
      checkResponse(data && (data.userId === null || typeof data.userId === 'string') && Array.isArray(data.credentials))
      return {
        userId: data.userId,
        credentials: data.credentials.map(normalizePasskeyCredential)
      }
    },

    async registerPasskeyCredential({ userId, username, credential }) {
      const data = await rpc('passkey_register', { userId, username, credential, now: Date.now() })
      checkResponse(data && typeof data.credentialId === 'string' && data.credentialId === credential.id)
      return { credentialId: data.credentialId, label: typeof data.label === 'string' ? data.label : '' }
    },

    async getPasskeyCredentialForVerify(credentialId) {
      const row = await rpc('passkey_get_credential', { credentialId })
      if (row === null) return null
      const parsed = normalizePasskeyCredential(row)
      checkResponse(parsed.id === credentialId && typeof parsed.publicKey === 'string' && typeof parsed.username === 'string')
      return parsed
    },

    async commitPasskeyCounter(update) {
      const committed = await rpc('passkey_commit_counter', { ...update, now: Date.now() })
      checkResponse(typeof committed === 'boolean')
      return committed
    },

    async renamePasskeyCredential({ username, credentialId, label }) {
      const updated = await rpc('passkey_rename', { username, credentialId, label, now: Date.now() })
      checkResponse(typeof updated === 'boolean')
      return updated
    },

    async deletePasskeyCredential({ username, credentialId }) {
      const deleted = await rpc('passkey_delete', { username, credentialId, now: Date.now() })
      checkResponse(typeof deleted === 'boolean')
      return deleted
    },

    async putEphemeral(kind, id, data, ttlMs) {
      checkKind(kind)
      const createdAt = Date.now()
      const expiresAt = Number.isFinite(data?.expiresAt) ? Math.trunc(data.expiresAt) : createdAt + ttlMs
      const payload = { ...data, createdAt, expiresAt }
      const saved = await rpc('ephemeral_put', { kind, id, data: payload, createdAt, expiresAt })
      checkResponse(typeof saved === 'boolean')
      return saved
    },

    async peekEphemeral(kind, id) {
      checkKind(kind)
      const row = await rpc('ephemeral_get', { kind, id, now: Date.now() })
      checkResponse(row === null || (typeof row === 'object' && !Array.isArray(row)))
      return row
    },

    async consumeEphemeral(kind, id) {
      checkKind(kind)
      const row = await rpc('ephemeral_consume', { kind, id, now: Date.now() })
      checkResponse(row === null || (typeof row === 'object' && !Array.isArray(row)))
      return row
    },

    async cancelEphemeral(kind, id) {
      checkKind(kind)
      checkResponse(await rpc('ephemeral_cancel', { kind, id }) === true)
    },

    async cleanupExpiredChallenges() {
      const result = await rpc('cleanup_challenges', { expiredBefore: Date.now() - 60_000, limit: 100 })
      checkResponse(result && typeof result === 'object' && typeof result.hasMore === 'boolean')
      return {
        scanned: readSafeInt(result.scanned),
        deleted: readSafeInt(result.deleted),
        skipped: readSafeInt(result.skipped),
        failed: readSafeInt(result.failed),
        hasMore: result.hasMore
      }
    },

    async importLegacy(bundle, options = {}) {
      const validatedCounters = validateCounterImport(bundle?.counters ?? {})
      const records = Object.values(validatedCounters).map(({ target, time, created_at, updated_at }) => ({
        key: Buffer.from(target, 'utf16le').toString('hex'),
        time,
        created_at,
        updated_at
      }))
      const now = Date.now()
      const passkey = bundle?.passkey && typeof bundle.passkey === 'object' ? bundle.passkey : {}
      const rawUsers = passkey.users && typeof passkey.users === 'object' ? passkey.users : {}
      const rawCredentials = passkey.credentials && typeof passkey.credentials === 'object' ? passkey.credentials : {}
      const rawChallenges = passkey.challenges && typeof passkey.challenges === 'object' ? passkey.challenges : {}
      const rawGrants = passkey.managementTokens && typeof passkey.managementTokens === 'object' ? passkey.managementTokens : {}

      const usersMap = new Map()
      for (const [userId, value] of Object.entries(rawUsers)) {
        const id = typeof value?.id === 'string' && value.id ? value.id : userId
        const username = typeof value?.username === 'string' && value.username ? value.username : id
        usersMap.set(id, {
          userId: id,
          username,
          createdAt: toSafeTimestamp(value?.createdAt, now),
          updatedAt: toSafeTimestamp(value?.updatedAt, now)
        })
      }

      const credentials = Object.entries(rawCredentials).map(([credentialId, value], index) => {
        const id = typeof value?.id === 'string' && value.id ? value.id : credentialId
        const userId = typeof value?.userId === 'string' && value.userId ? value.userId : 'admin'
        if (!usersMap.has(userId)) {
          usersMap.set(userId, { userId, username: 'admin', createdAt: now, updatedAt: now })
        }
        return {
          id,
          userId,
          webAuthnUserID: typeof value?.webAuthnUserID === 'string' && value.webAuthnUserID ? value.webAuthnUserID : userId,
          label: typeof value?.label === 'string' && value.label.trim() ? value.label.trim().slice(0, 64) : `Passkey ${index + 1}`,
          publicKey: String(value?.publicKey || ''),
          publicKeyFormat: typeof value?.publicKeyFormat === 'string' && value.publicKeyFormat ? value.publicKeyFormat : 'legacy',
          counter: toSafeTimestamp(value?.counter, 0),
          transports: Array.isArray(value?.transports) ? value.transports.filter(t => typeof t === 'string') : [],
          deviceType: typeof value?.deviceType === 'string' && value.deviceType ? value.deviceType : 'singleDevice',
          backedUp: Boolean(value?.backedUp),
          createdAt: toSafeTimestamp(value?.createdAt, now),
          lastUsedAt: Number.isSafeInteger(value?.lastUsedAt) && value.lastUsedAt >= 0 ? value.lastUsedAt : null
        }
      })

      const ephemeral = []
      let importedChallenges = 0
      for (const [challengeId, value] of Object.entries(rawChallenges)) {
        const createdAt = toSafeTimestamp(value?.createdAt, now)
        const expiresAt = toSafeTimestamp(value?.expiresAt, createdAt + LEGACY_TTL_MS)
        if (expiresAt > now && value && typeof value === 'object') {
          const clean = sanitizeLegacyEphemeral('passkey_challenge', { ...value, expiresAt })
          ephemeral.push({ kind: 'passkey_challenge', id: challengeId, data: clean, createdAt, expiresAt })
          importedChallenges++
        }
      }
      let importedManagementTokens = 0
      for (const [tokenId, value] of Object.entries(rawGrants)) {
        const createdAt = toSafeTimestamp(value?.createdAt, now)
        const expiresAt = toSafeTimestamp(value?.expiresAt, createdAt + LEGACY_TTL_MS)
        if (expiresAt > now && value && typeof value === 'object') {
          const data = sanitizeLegacyEphemeral('passkey_management', { ...value, expiresAt })
          ephemeral.push({ kind: 'passkey_management', id: tokenId, data, createdAt, expiresAt })
          importedManagementTokens++
        }
      }

      const deleted = await rpc('import_legacy', {
        records,
        daily: {},
        token: env.ADMIN_TOKEN || bundle?.system?.token || null,
        allowedDomains: Array.isArray(bundle?.system?.allowedDomains) ? bundle.system.allowedDomains : [],
        users: [...usersMap.values()],
        credentials,
        ephemeral,
        requireUninitialized: options.requireUninitialized === true,
        hasEnvAdminToken: Boolean(env.ADMIN_TOKEN),
        now
      })
      checkResponse(deleted && typeof deleted === 'object')

      return {
        migrated: true,
        importedCounters: records.length,
        importedUsers: Object.keys(rawUsers).length,
        importedCredentials: credentials.length,
        importedChallenges,
        importedManagementTokens,
        deletedCounters: 0,
        deletedUsers: readSafeInt(deleted.deletedUsers),
        deletedCredentials: readSafeInt(deleted.deletedCredentials),
        deletedChallenges: readSafeInt(deleted.deletedChallenges),
        deletedManagementTokens: readSafeInt(deleted.deletedManagementTokens)
      }
    }
  }
}
