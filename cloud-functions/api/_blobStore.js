import { getStore, PreconditionFailedError } from '@edgeone/pages-blob'

import { validateCounterTarget, validateCounterValue, validateDeleteTargets } from './_counterValidation.js'

const DEFAULT_STORE_NAME = 'open-kounter'
const STRONG_CONSISTENCY = 'strong'
const SYSTEM_STATE_KEY = 'system/state.json'
const COUNTERS_DOC_KEY = 'system/counters.json'
const PASSKEY_USERS_PREFIX = 'passkey/users/'
const PASSKEY_CREDENTIALS_PREFIX = 'passkey/credentials/'
const PASSKEY_CHALLENGES_PREFIX = 'passkey/challenges/'
const PASSKEY_MANAGEMENT_TOKENS_PREFIX = 'passkey/management-tokens/'
const OIDC_STATES_PREFIX = 'oidc/states/'
const OIDC_SESSIONS_PREFIX = 'oidc/sessions/'
const CONSUMED_PREFIX = 'auth/consumed/'
const LOCKS_PREFIX = 'locks/'
const DEFAULT_LOCK_TTL_MS = 5000
const DEFAULT_LOCK_ATTEMPTS = 20
const DEFAULT_LOCK_RETRY_MS = 40
const DAILY_STATS_MAX_DAYS = 30
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const DAILY_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function createOpenKounterStore(env) {
  return getStore({
    name: env?.OPEN_KOUNTER_BLOB_STORE || env?.BLOB_STORE_NAME || DEFAULT_STORE_NAME,
    consistency: STRONG_CONSISTENCY
  })
}

export function createEmptySystemState() {
  return {
    token: null,
    allowedDomains: [],
    initializedAt: 0,
    updatedAt: 0,
    version: '2.0'
  }
}

export function normalizeSystemState(state) {
  const normalized = {
    ...createEmptySystemState(),
    ...(state || {})
  }

  if (!Array.isArray(normalized.allowedDomains)) {
    normalized.allowedDomains = []
  }

  if (!normalized.token) {
    normalized.initializedAt = 0
  }

  return normalized
}

export async function readJson(store, key) {
  const value = await store.get(key, { type: 'json', consistency: STRONG_CONSISTENCY })
  return value ?? null
}

export async function writeJson(store, key, value, options) {
  await store.setJSON(key, value, options)
}

export async function deleteJson(store, key) {
  await store.delete(key)
}

export async function loadSystemState(store) {
  const state = await readJson(store, SYSTEM_STATE_KEY)
  return normalizeSystemState(state)
}

export async function saveSystemState(store, state, options) {
  const normalized = normalizeSystemState(state)
  await writeJson(store, SYSTEM_STATE_KEY, normalized, options)
  return normalized
}

export async function updateSystemState(store, updater) {
  return withBlobLock(store, `${LOCKS_PREFIX}system-state.json`, async () => {
    let stored = await readJson(store, SYSTEM_STATE_KEY)
    if (stored === null) {
      // Recover a transient 404 before computing the update.
      stored = await readJson(store, SYSTEM_STATE_KEY)
    }
    const next = normalizeSystemState(await updater(normalizeSystemState(stored)))
    // A conditional create also protects an existing document if both reads missed it.
    return saveSystemState(store, next, { onlyIfNew: stored === null })
  })
}

export function createEmptyCountersDocument() {
  return {
    items: {},
    daily: {},
    updatedAt: 0,
    version: '2.1'
  }
}

export function formatStatsDayKey(timestamp = Date.now()) {
  const numeric = Number(timestamp)
  const base = Number.isFinite(numeric) ? numeric : Date.now()
  return new Date(base + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10)
}

export function listRecentDayKeys(days = 14, now = Date.now()) {
  const safeDays = Math.max(1, Math.min(DAILY_STATS_MAX_DAYS, Number.parseInt(days, 10) || 14))
  const keys = []
  for (let offset = safeDays - 1; offset >= 0; offset--) {
    keys.push(formatStatsDayKey(now - offset * DAY_MS))
  }
  return keys
}

function isValidDayKey(key) {
  if (typeof key !== 'string' || !DAILY_DATE_PATTERN.test(key)) return false
  const parsed = Date.parse(`${key}T00:00:00.000Z`)
  if (!Number.isFinite(parsed)) return false
  return new Date(parsed).toISOString().slice(0, 10) === key
}

export function normalizeDailyStats(daily) {
  if (!daily || typeof daily !== 'object' || Array.isArray(daily)) return {}
  const validEntries = Object.entries(daily)
    .filter(([day, bucket]) => isValidDayKey(day) && bucket && typeof bucket === 'object' && !Array.isArray(bucket))
    .sort(([left], [right]) => left.localeCompare(right))
    .slice(-DAILY_STATS_MAX_DAYS)

  return Object.fromEntries(validEntries.map(([day, bucket]) => [day, {
    sitePv: normalizeNonNegativeSafeInt(bucket.sitePv),
    siteUv: normalizeNonNegativeSafeInt(bucket.siteUv),
    pageViews: normalizeNonNegativeSafeInt(bucket.pageViews)
  }]))
}

function normalizeNonNegativeSafeInt(value) {
  const parsed = Number.parseInt(value, 10)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return 0
  return parsed
}

export function validateDailyImport(daily) {
  if (daily === undefined) return {}
  if (!daily || typeof daily !== 'object' || Array.isArray(daily)) {
    throw new Error('daily must be an object')
  }
  const entries = Object.entries(daily).map(([day, bucket]) => {
    if (!isValidDayKey(day) || !bucket || typeof bucket !== 'object' || Array.isArray(bucket)) {
      throw new Error('Invalid daily stats entry')
    }
    return [day, {
      sitePv: bucket.sitePv === undefined ? 0 : validateCounterValue(bucket.sitePv),
      siteUv: bucket.siteUv === undefined ? 0 : validateCounterValue(bucket.siteUv),
      pageViews: bucket.pageViews === undefined ? 0 : validateCounterValue(bucket.pageViews)
    }]
  })
  return Object.fromEntries(
    entries
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(-DAILY_STATS_MAX_DAYS)
  )
}

export function recordDailyCounterIncrement(daily, targets, timestamp = Date.now()) {
  const normalized = normalizeDailyStats(daily)
  if (!Array.isArray(targets) || targets.length === 0) return normalized

  const dayKey = formatStatsDayKey(timestamp)
  const currentBucket = Object.hasOwn(normalized, dayKey)
    ? normalized[dayKey]
    : { sitePv: 0, siteUv: 0, pageViews: 0 }

  let sitePv = validateCounterValue(currentBucket.sitePv)
  let siteUv = validateCounterValue(currentBucket.siteUv)
  let pageViews = validateCounterValue(currentBucket.pageViews)

  for (const target of targets) {
    if (target === 'site-pv') {
      sitePv = validateCounterValue(sitePv + 1)
    } else if (target === 'site-uv') {
      siteUv = validateCounterValue(siteUv + 1)
    } else {
      pageViews = validateCounterValue(pageViews + 1)
    }
  }

  return normalizeDailyStats({
    ...normalized,
    [dayKey]: { sitePv, siteUv, pageViews }
  })
}

export function normalizeCountersDocument(document) {
  const normalized = {
    ...createEmptyCountersDocument(),
    ...(document || {})
  }

  const items = normalized.items && typeof normalized.items === 'object' ? normalized.items : {}
  normalized.items = Object.fromEntries(
    Object.entries(items)
      .map(([target, value]) => [target, normalizeCounterRecord(target, value)])
      .filter(([, value]) => value)
  )
  normalized.daily = normalizeDailyStats(normalized.daily)
  normalized.updatedAt = Number(normalized.updatedAt) || 0
  normalized.version = normalized.version || '2.1'

  return normalized
}

export async function loadCountersDocument(store) {
  const existing = await readJson(store, COUNTERS_DOC_KEY)
  if (existing) {
    return normalizeCountersDocument(existing)
  }

  return createEmptyCountersDocument()
}

export async function saveCountersDocument(store, document, options) {
  const normalized = normalizeCountersDocument(document)
  await writeJson(store, COUNTERS_DOC_KEY, normalized, options)
  return normalized
}

export async function updateCountersDocument(store, updater) {
  return withBlobLock(store, `${LOCKS_PREFIX}counters-document.json`, async () => {
    let stored = await readJson(store, COUNTERS_DOC_KEY)
    if (stored === null) {
      // Recover a transient 404 before computing the update.
      stored = await readJson(store, COUNTERS_DOC_KEY)
    }
    const next = await updater(normalizeCountersDocument(stored))
    // A conditional create also protects an existing document if both reads missed it.
    return saveCountersDocument(store, next, { onlyIfNew: stored === null })
  })
}

export function passkeyUserKey(userId) {
  return `${PASSKEY_USERS_PREFIX}${encodeKeySegment(userId)}.json`
}

export function passkeyUserLockKey(userId) {
  return `${LOCKS_PREFIX}passkey/users/${encodeKeySegment(userId)}.json`
}

export function passkeyCredentialKey(credentialId) {
  return `${PASSKEY_CREDENTIALS_PREFIX}${encodeKeySegment(credentialId)}.json`
}

export function passkeyChallengeKey(challengeId) {
  return `${PASSKEY_CHALLENGES_PREFIX}${encodeKeySegment(challengeId)}.json`
}

export function passkeyManagementTokenKey(tokenId) {
  return `${PASSKEY_MANAGEMENT_TOKENS_PREFIX}${encodeKeySegment(tokenId)}.json`
}

export function oidcStateKey(id) {
  return `${OIDC_STATES_PREFIX}${encodeKeySegment(id)}.json`
}

export function oidcSessionKey(id) {
  return `${OIDC_SESSIONS_PREFIX}${encodeKeySegment(id)}.json`
}

export function consumedDocumentKey(key) {
  return `${CONSUMED_PREFIX}${encodeKeySegment(key)}`
}

export function legacyMigrationLockKey() {
  return `${LOCKS_PREFIX}legacy-migration.json`
}

export function challengeCleanupStateKey() {
  return 'system/maintenance/passkey-challenges.json'
}

export async function listPrefixedKeysPage(store, prefix, cursor = '') {
  if (!prefix) throw new Error('Missing storage prefix')
  return store.list({ prefix, cursor, limit: 100, paginate: false, consistency: STRONG_CONSISTENCY })
}

// onlyIfNew elects exactly one consumer; read-then-delete alone is not atomic.
// Receipts must not be removed while a request that read the original can still run.
export async function consumeTransientJson(store, key) {
  const value = await readJson(store, key)
  if (!value || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now()) return null
  try {
    await writeJson(store, consumedDocumentKey(key), {
      expiresAt: value.expiresAt,
      consumedAt: Date.now()
    }, { onlyIfNew: true })
  } catch (error) {
    if (error instanceof PreconditionFailedError) return null
    throw error
  }
  await deleteJson(store, key)
  return value.expiresAt > Date.now() ? value : null
}

export async function getCounterRecord(store, target) {
  validateCounterTarget(target)
  const document = await loadCountersDocument(store)
  return Object.hasOwn(document.items, target) ? document.items[target] : null
}

export async function setCounterRecord(store, target, value) {
  return updateCounterRecord(store, target, () => value)
}

export async function deleteCounterRecord(store, target) {
  validateCounterTarget(target)
  await updateCountersDocument(store, (current) => {
    const next = {
      ...current,
      items: { ...current.items },
      updatedAt: Date.now()
    }
    delete next.items[target]
    return next
  })
}

export async function deleteCounterRecordsBatch(store, targets) {
  const uniqueTargets = validateDeleteTargets(targets)
  if (uniqueTargets.length === 0) {
    return { deletedCount: 0, targets: [] }
  }

  let deletedCount = 0
  await updateCountersDocument(store, (current) => {
    const nextItems = { ...current.items }
    deletedCount = 0
    for (const target of uniqueTargets) {
      if (Object.hasOwn(nextItems, target)) {
        delete nextItems[target]
        deletedCount++
      }
    }
    return {
      ...current,
      items: nextItems,
      updatedAt: Date.now()
    }
  })

  return { deletedCount, targets: uniqueTargets }
}

export async function updateCounterRecord(store, target, updater) {
  validateCounterTarget(target)
  return updateCountersDocument(store, (current) => {
    const currentRecord = Object.hasOwn(current.items, target) ? current.items[target] : null
    const nextRecord = normalizeCounterRecord(target, updater(currentRecord))
    const next = {
      ...current,
      items: {
        ...current.items
      },
      updatedAt: Date.now()
    }

    if (nextRecord) {
      Object.defineProperty(next.items, target, {
        value: nextRecord, enumerable: true, configurable: true, writable: true
      })
    } else {
      delete next.items[target]
    }

    return next
  }).then((document) => Object.hasOwn(document.items, target) ? document.items[target] : null)
}

// Validate the whole replacement before acquiring a lock or writing anything.
export function validateCounterImport(counters) {
  if (!counters || typeof counters !== 'object' || Array.isArray(counters)) {
    throw new Error('counters must be an object')
  }
  const now = Date.now()
  return Object.fromEntries(Object.entries(counters).map(([target, raw]) => {
    validateCounterTarget(target)
    const record = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
    const value = record ? record.time : raw
    const count = validateCounterValue(value)
    const timestamps = {}
    for (const field of ['created_at', 'updated_at']) {
      const value = record?.[field] ?? now
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid counter timestamp')
      timestamps[field] = value
    }
    return [target, { target, time: count, ...timestamps }]
  }))
}

export async function replaceAllCounterRecords(store, counters, daily) {
  const items = validateCounterImport(counters)
  const normalizedDaily = validateDailyImport(daily)

  const document = await withBlobLock(store, `${LOCKS_PREFIX}counters-document.json`, () =>
    saveCountersDocument(store, {
      items,
      daily: normalizedDaily,
      updatedAt: Date.now(),
      version: '2.1'
    })
  )

  return Object.keys(document.items).length
}

export async function listCounterTargets(store) {
  const document = await loadCountersDocument(store)
  return Object.keys(document.items)
}

export async function listCounterRecords(store) {
  const document = await loadCountersDocument(store)
  return Object.values(document.items)
}

export async function listPrefixedJson(store, prefix) {
  const result = await store.list({ prefix, consistency: STRONG_CONSISTENCY })
  const entries = await Promise.all((result.blobs || []).map(async ({ key }) => [key, await readJson(store, key)]))
  return entries.filter(([, value]) => value)
}

export async function purgeExpiredDocument(store, key, expiresAt) {
  if (expiresAt && expiresAt <= Date.now()) {
    await deleteJson(store, key)
    return true
  }
  return false
}

export async function withBlobLock(store, lockKey, fn, options = {}) {
  const ttlMs = options.ttlMs || DEFAULT_LOCK_TTL_MS
  const retryMs = options.retryMs || DEFAULT_LOCK_RETRY_MS
  const maxAttempts = options.maxAttempts || DEFAULT_LOCK_ATTEMPTS
  const requestId = generateRequestId()

  let acquired = false
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await writeJson(store, lockKey, {
        requestId,
        expiresAt: Date.now() + ttlMs,
        createdAt: Date.now()
      }, { onlyIfNew: true })
      acquired = true
      break
    } catch (error) {
      if (!(error instanceof PreconditionFailedError)) throw error
      // Expiry does not fence an old writer. Never steal/delete another owner's
      // lock; an orphan requires recovery after all in-flight writers are stopped.
      await sleep(retryMs + Math.floor(Math.random() * retryMs))
    }
  }
  if (acquired) {
    try {
      return await fn()
    } finally {
      const activeLock = await readJson(store, lockKey)
      if (activeLock?.requestId === requestId) await deleteJson(store, lockKey)
    }
  }

  throw new Error(`Blob lock timeout: ${lockKey}`)
}

export function normalizeCounterRecord(target, data) {
  if (!data) {
    return null
  }

  if (typeof data === 'number') {
    return {
      target,
      time: Number(data) || 0,
      created_at: 0,
      updated_at: 0
    }
  }

  if (typeof data === 'string') {
    const count = Number.parseInt(data, 10)
    return {
      target,
      time: Number.isNaN(count) ? 0 : count,
      created_at: 0,
      updated_at: 0
    }
  }

  return {
    target,
    time: Number.parseInt(data.time, 10) || 0,
    created_at: Number(data.created_at) || 0,
    updated_at: Number(data.updated_at) || 0
  }
}

export function encodeKeySegment(value) {
  return encodeURIComponent(String(value))
}

export function decodeKeySegment(value) {
  return decodeURIComponent(value)
}

export function isStorageLockKey(key) {
  return key.startsWith(LOCKS_PREFIX)
}

export function getStoragePrefixes() {
  return {
    countersDocument: COUNTERS_DOC_KEY,
    passkeyUsers: PASSKEY_USERS_PREFIX,
    passkeyCredentials: PASSKEY_CREDENTIALS_PREFIX,
    passkeyChallenges: PASSKEY_CHALLENGES_PREFIX,
    passkeyManagementTokens: PASSKEY_MANAGEMENT_TOKENS_PREFIX,
    oidcStates: OIDC_STATES_PREFIX,
    oidcSessions: OIDC_SESSIONS_PREFIX,
    consumed: CONSUMED_PREFIX
  }
}

function generateRequestId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export { COUNTERS_DOC_KEY, SYSTEM_STATE_KEY }
