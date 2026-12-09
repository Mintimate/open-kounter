import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'

import { extractOidcIdentities } from './_authStore.js'
import { sanitizeLegacyEphemeral } from './_authTokens.js'
import {
  COUNTERS_DOC_KEY,
  SYSTEM_STATE_KEY,
  challengeCleanupStateKey,
  decodeKeySegment,
  getStoragePrefixes,
  isStorageLockKey,
  validateCounterImport,
  validateDailyImport
} from './_blobStore.js'
import { normalizeAllowedDomains } from './_counterValidation.js'

const READ_CONCURRENCY = 32
const prefixes = getStoragePrefixes()
const EPHEMERAL_PREFIXES = [
  [prefixes.passkeyChallenges, 'passkey_challenge'],
  [prefixes.passkeyManagementTokens, 'passkey_management'],
  [prefixes.oidcStates, 'oidc_state'],
  [prefixes.oidcSessions, 'oidc_session']
]

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function safeUint(value, fallback = 0) {
  if (value === undefined || value === null) return fallback
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Source contains an invalid numeric timestamp or counter')
  return value
}

function parseJsonKeySegment(key, prefix) {
  if (!key.startsWith(prefix) || !key.endsWith('.json')) return null
  const raw = key.slice(prefix.length, -5)
  if (!raw) throw new Error('Source contains an invalid key segment')
  try {
    return decodeKeySegment(raw)
  } catch {
    throw new Error('Source contains an invalid key segment')
  }
}

function parseEphemeralBlobKey(key) {
  for (const [prefix, kind] of EPHEMERAL_PREFIXES) {
    const id = parseJsonKeySegment(key, prefix)
    if (id !== null) return { kind, id }
  }
  return null
}

export async function inspectMigrationSource(store) {
  const { blobs, cursor } = await store.list({ paginate: false, consistency: 'strong' })
  if (!Array.isArray(blobs) || blobs.length > 1000 || blobs.some(item => typeof item?.key !== 'string')) {
    throw new Error('Source listing failed')
  }
  return {
    listedCount: blobs.length,
    hasMore: Boolean(cursor),
    hasSystemState: blobs.some(({ key }) => key === SYSTEM_STATE_KEY),
    hasCounters: blobs.some(({ key }) => key === COUNTERS_DOC_KEY),
    hasLocks: blobs.some(({ key }) => isStorageLockKey(key))
  }
}

export async function inspectMigrationDestination(rpc) {
  const raw = await rpc('plan')
  const { fingerprint, counterCount, dailyCount, oidcCount, passkeyCount, ephemeralCount, initialized } = raw ?? {}
  if (!isFingerprint(fingerprint) || typeof initialized !== 'boolean'
      || ![counterCount, dailyCount, oidcCount, passkeyCount, ephemeralCount].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Invalid destination summary')
  }
  return { fingerprint, counterCount, dailyCount, oidcCount, passkeyCount, ephemeralCount, initialized }
}

async function inventory(store) {
  const { blobs } = await store.list({ consistency: 'strong' })
  if (!Array.isArray(blobs)) throw new Error('Source listing failed')
  const entries = new Map()
  for (const { key, etag } of blobs) {
    if (typeof key !== 'string' || !key || typeof etag !== 'string' || !etag || entries.has(key)) {
      throw new Error('Source listing failed')
    }
    if (isStorageLockKey(key)) throw new Error('Source has an active or orphaned lock')
    entries.set(key, etag)
  }
  if (!entries.has(SYSTEM_STATE_KEY)) throw new Error('Source is missing its system state')
  return [...entries].sort(([a], [b]) => compareStrings(a, b))
}

export async function readMigrationSource(store) {
  const before = await inventory(store)
  let records = []
  let daily = {}
  let system = null
  let oidcIdentities = []
  const usersById = new Map()
  const credentialsById = new Map()
  const activeEphemeral = new Map()
  const consumedEphemeral = new Map()

  for (let i = 0; i < before.length; i += READ_CONCURRENCY) {
    const entries = await Promise.all(before.slice(i, i + READ_CONCURRENCY).map(async ([key]) => {
      const bytes = await store.get(key, { type: 'arrayBuffer', consistency: 'strong' })
      if (bytes === null) throw new Error('Source changed during migration')
      try {
        return [key, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))]
      } catch {
        throw new Error('Source contains an invalid JSON document')
      }
    }))

    for (const [key, value] of entries) {
      if (key === challengeCleanupStateKey()) continue

      if (key === COUNTERS_DOC_KEY) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Source contains an invalid JSON document')
        const validated = validateCounterImport(value.items ?? {})
        records = Object.values(validated).map(({ target, time }) => ({
          key: Buffer.from(target, 'utf16le').toString('hex'),
          time,
          created_at: safeUint(value.items?.[target]?.created_at, 0),
          updated_at: safeUint(value.items?.[target]?.updated_at, 0)
        })).sort((a, b) => compareStrings(a.key, b.key))
        daily = validateDailyImport(value.daily)
        if (Object.keys(value.daily ?? {}).length !== Object.keys(daily).length) {
          throw new Error('Unsupported source history')
        }
        continue
      }

      if (key === SYSTEM_STATE_KEY) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Source is missing its system state')
        const token = typeof value.token === 'string' && value.token ? value.token : null
        system = {
          token,
          allowedDomains: normalizeAllowedDomains(Array.isArray(value.allowedDomains) ? value.allowedDomains : []),
          initializedAt: token ? safeUint(value.initializedAt, 0) : 0,
          updatedAt: safeUint(value.updatedAt, 0),
          version: typeof value.version === 'string' && value.version ? value.version : '2.0'
        }
        oidcIdentities = extractOidcIdentities(value)
          .sort((a, b) => compareStrings(a.issuer, b.issuer) || compareStrings(a.sub, b.sub))
        continue
      }

      const passkeyUserId = parseJsonKeySegment(key, prefixes.passkeyUsers)
      if (passkeyUserId !== null) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Source contains an invalid Passkey user')
        const userId = typeof value.id === 'string' && value.id ? value.id : passkeyUserId
        const username = typeof value.username === 'string' && value.username ? value.username : userId
        usersById.set(userId, {
          userId,
          username,
          createdAt: safeUint(value.createdAt, 0),
          updatedAt: safeUint(value.updatedAt, 0)
        })
        continue
      }

      const passkeyCredId = parseJsonKeySegment(key, prefixes.passkeyCredentials)
      if (passkeyCredId !== null) {
        if (!value || typeof value !== 'object' || Array.isArray(value)
            || typeof value.userId !== 'string' || !value.userId
            || typeof value.publicKey !== 'string' || !value.publicKey) {
          throw new Error('Source contains an invalid Passkey credential')
        }
        const id = typeof value.id === 'string' && value.id ? value.id : passkeyCredId
        credentialsById.set(id, {
          id,
          userId: value.userId,
          webAuthnUserID: typeof value.webAuthnUserID === 'string' && value.webAuthnUserID ? value.webAuthnUserID : value.userId,
          label: typeof value.label === 'string' ? value.label.trim().slice(0, 64) : '',
          publicKey: value.publicKey,
          publicKeyFormat: typeof value.publicKeyFormat === 'string' && value.publicKeyFormat ? value.publicKeyFormat : 'legacy',
          counter: safeUint(value.counter, 0),
          transports: Array.isArray(value.transports) ? value.transports.filter(t => typeof t === 'string') : [],
          deviceType: typeof value.deviceType === 'string' && value.deviceType ? value.deviceType : 'singleDevice',
          backedUp: Boolean(value.backedUp),
          createdAt: safeUint(value.createdAt, 0),
          lastUsedAt: value.lastUsedAt === undefined || value.lastUsedAt === null ? null : safeUint(value.lastUsedAt, 0)
        })
        continue
      }

      const ephemeral = parseEphemeralBlobKey(key)
      if (ephemeral !== null) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Source contains an invalid transient document')
        const cleanPayload = sanitizeLegacyEphemeral(ephemeral.kind, value)
        const createdAt = safeUint(value.createdAt, 0)
        const expiresAt = safeUint(value.expiresAt, createdAt)
        activeEphemeral.set(`${ephemeral.kind}\0${ephemeral.id}`, {
          kind: ephemeral.kind,
          id: ephemeral.id,
          payload: cleanPayload,
          createdAt,
          expiresAt,
          consumedAt: null
        })
        continue
      }

      if (key.startsWith(prefixes.consumed)) {
        let originalKey
        try {
          originalKey = decodeKeySegment(key.slice(prefixes.consumed.length))
        } catch {
          throw new Error('Source contains an invalid consumed receipt key')
        }
        const consumedTarget = parseEphemeralBlobKey(originalKey)
        if (!consumedTarget || !value || typeof value !== 'object' || Array.isArray(value)) {
          throw new Error('Source contains an invalid consumed receipt')
        }
        const consumedAt = safeUint(value.consumedAt, 0)
        const expiresAt = safeUint(value.expiresAt, consumedAt)
        consumedEphemeral.set(`${consumedTarget.kind}\0${consumedTarget.id}`, {
          kind: consumedTarget.kind,
          id: consumedTarget.id,
          payload: null,
          createdAt: consumedAt,
          expiresAt,
          consumedAt
        })
        continue
      }

      throw new Error('Source contains an unsupported document key')
    }
  }

  if (!system) throw new Error('Source is missing its system state')

  for (const cred of credentialsById.values()) {
    if (!usersById.has(cred.userId)) {
      throw new Error('Source contains an orphaned Passkey credential')
    }
  }

  // A consumed receipt always supersedes an unconsumed original if interrupted mid-delete.
  const mergedEphemeral = new Map(activeEphemeral)
  for (const [compoundKey, receipt] of consumedEphemeral) {
    mergedEphemeral.set(compoundKey, receipt)
  }

  if (JSON.stringify(before) !== JSON.stringify(await inventory(store))) {
    throw new Error('Source changed during migration')
  }

  const passkeyUsers = [...usersById.values()].sort((a, b) => compareStrings(a.userId, b.userId))
  const passkeyCredentials = [...credentialsById.values()].sort((a, b) => compareStrings(a.id, b.id))
  const ephemeralTokens = [...mergedEphemeral.values()]
    .sort((a, b) => compareStrings(a.kind, b.kind) || compareStrings(a.id, b.id))

  const snapshot = {
    records,
    daily,
    system,
    oidcIdentities,
    passkeyUsers,
    passkeyCredentials,
    ephemeralTokens
  }
  const fingerprint = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
  const summary = {
    fingerprint,
    counterCount: records.length,
    dailyCount: Object.keys(daily).length,
    oidcCount: oidcIdentities.length,
    passkeyCount: passkeyCredentials.length,
    ephemeralCount: ephemeralTokens.length,
    initialized: system.token !== null
  }
  return { snapshot, summary }
}

export async function runStorageMigration(store, rpc, input) {
  const action = input?.action
  if (!['plan', 'apply', 'verify'].includes(action)) throw new Error('Unknown migration action')
  const { snapshot, summary } = await readMigrationSource(store)
  if (action === 'plan') {
    return { source: summary, destination: await inspectMigrationDestination(rpc) }
  }
  if (action === 'apply') {
    if (input.expectedSource !== summary.fingerprint) throw new Error('Source changed since plan')
    if (!isFingerprint(input.expectedDestination)) throw new Error('Missing destination fingerprint')
    await rpc('apply', { ...snapshot, expectedFingerprint: input.expectedDestination })
  }
  const check = await rpc('verify', snapshot)
  if (check?.verified !== true
      || check.counterCount !== summary.counterCount
      || check.dailyCount !== summary.dailyCount
      || check.oidcCount !== summary.oidcCount
      || check.passkeyCount !== summary.passkeyCount
      || check.ephemeralCount !== summary.ephemeralCount
      || check.initialized !== summary.initialized) {
    throw new Error('Destination differs from source')
  }
  return { verified: true, source: summary }
}

function isFingerprint(value) {
  return typeof value === 'string' && value.length === 64 && !/[^0-9a-f]/.test(value)
}
