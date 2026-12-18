import { createPostgresRpc, SQL_DATABASE } from './_postgresRpc.js'

const EPHEMERAL_KINDS = new Set(['passkey_challenge', 'passkey_management'])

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

export function createPostgresAuthStore(env) {
  let rpcClient
  const rpc = (...args) => (rpcClient ??= createPostgresRpc(env, 'open_kounter_auth_v1'))(...args)

  return {
    mode: env?.[SQL_DATABASE]?.type ?? 'postgresql',

    async getState() {
      const raw = await rpc('get_state')
      checkResponse(raw && typeof raw === 'object' && !Array.isArray(raw)
        && (raw.token === null || (typeof raw.token === 'string' && raw.token.length > 0))
        && Array.isArray(raw.allowedDomains) && raw.allowedDomains.every(d => typeof d === 'string')
        && (raw.ignoredTargets === undefined || (Array.isArray(raw.ignoredTargets) && raw.ignoredTargets.every(t => typeof t === 'string')))
        && (raw.lastChallengeCleanup === undefined || raw.lastChallengeCleanup === null || (typeof raw.lastChallengeCleanup === 'object' && !Array.isArray(raw.lastChallengeCleanup))))
      const token = raw.token
      return {
        token,
        allowedDomains: raw.allowedDomains,
        ignoredTargets: Array.isArray(raw.ignoredTargets) ? raw.ignoredTargets : [],
        lastChallengeCleanup: raw.lastChallengeCleanup ?? null,
        initializedAt: token ? readSafeInt(raw.initializedAt) : 0,
        updatedAt: readSafeInt(raw.updatedAt),
        version: typeof raw.version === 'string' && raw.version ? raw.version : '3.0',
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

    async setIgnoredTargets(ignoredTargets) {
      const saved = await rpc('set_ignored_targets', { ignoredTargets, now: Date.now() })
      checkResponse(Array.isArray(saved) && saved.every(t => typeof t === 'string'))
      return saved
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

    async cleanupExpiredChallenges(source = 'manual') {
      const now = Date.now()
      const result = await rpc('cleanup_challenges', {
        expiredBefore: now - 60_000,
        now,
        source: source === 'scheduled' ? 'scheduled' : 'manual',
        limit: 100
      })
      checkResponse(result && typeof result === 'object' && typeof result.hasMore === 'boolean')
      return {
        scanned: readSafeInt(result.scanned),
        deleted: readSafeInt(result.deleted),
        skipped: readSafeInt(result.skipped),
        failed: readSafeInt(result.failed),
        hasMore: result.hasMore
      }
    }
  }
}
