import { Buffer } from 'node:buffer'

import {
  validateCounterImport,
  validateCounterTarget,
  validateCounterValue,
  validateDailyImport,
  validateDeleteTargets
} from './_counterValidation.js'
import { createPostgresRpc, SQL_DATABASE } from './_postgresRpc.js'

function encodeTarget(target) {
  return Buffer.from(validateCounterTarget(target), 'utf16le').toString('hex')
}

function checkResponse(valid) {
  if (!valid) throw new Error('Invalid PostgreSQL counter response')
}

function readNumber(value) {
  checkResponse(Number.isSafeInteger(value) && value >= 0)
  return value
}

function readRecord(row, expectedKey) {
  const key = row?.key
  checkResponse(typeof key === 'string' && key.length > 0 && key.length <= 8192 && key.length % 4 === 0 &&
    !/[^0-9a-f]/.test(key) && (expectedKey === undefined || key === expectedKey))
  const target = validateCounterTarget(Buffer.from(key, 'hex').toString('utf16le'))
  return { target, time: readNumber(row.time), created_at: readNumber(row.created_at), updated_at: readNumber(row.updated_at) }
}

export function createPostgresCounters(env) {
  const rpc = createPostgresRpc(env, 'open_kounter_counters_v1')
  return {
    async get(target) {
      const key = encodeTarget(target)
      const row = await rpc('get', { key })
      return row === null ? null : readRecord(row, key)
    },
    async increment(targets) {
      if (!Array.isArray(targets) || targets.length > 100) throw new Error('Invalid increment batch')
      if (!targets.length) return []
      const keys = targets.map(encodeTarget)
      const counts = await rpc('inc', { keys, now: Date.now() })
      checkResponse(Array.isArray(counts) && counts.length === targets.length)
      return targets.map((target, index) => {
        const time = readNumber(counts[index])
        checkResponse(time > 0)
        return { target, time }
      })
    },
    async set(target, value) {
      const key = encodeTarget(target)
      const count = validateCounterValue(value)
      const row = readRecord(await rpc('set', { key, value: count, now: Date.now() }), key)
      checkResponse(row.time === count)
      return row
    },
    async delete(targets) {
      const unique = validateDeleteTargets(targets)
      if (!unique.length) return { deletedCount: 0, targets: [] }
      const deletedCount = readNumber(await rpc('delete', { keys: unique.map(encodeTarget) }))
      checkResponse(deletedCount <= unique.length)
      return { deletedCount, targets: unique }
    },
    async snapshot() {
      const data = await rpc('snapshot')
      checkResponse(Array.isArray(data?.records) && data.daily && typeof data.daily === 'object' && !Array.isArray(data.daily))
      const items = Object.create(null)
      for (const row of data.records) {
        const record = readRecord(row)
        checkResponse(!Object.hasOwn(items, record.target))
        items[record.target] = record
      }
      for (const bucket of Object.values(data.daily)) {
        readNumber(bucket?.sitePv)
        readNumber(bucket?.siteUv)
        readNumber(bucket?.pageViews)
      }
      const daily = validateDailyImport(data.daily)
      checkResponse(Object.keys(daily).length === Object.keys(data.daily).length)
      return { items, daily }
    },
    async replace(counters, daily, { onlyIfEmpty = false, allowedDomains, ignoredTargets } = {}) {
      const items = validateCounterImport(counters)
      const records = Object.values(items).map(({ target, time, created_at, updated_at }) =>
        ({ key: encodeTarget(target), time, created_at, updated_at }))
      const payload = { records, daily: validateDailyImport(daily) }
      if (env?.[SQL_DATABASE]) Object.assign(payload, { allowedDomains, ignoredTargets })
      if (onlyIfEmpty) payload.onlyIfEmpty = true
      const count = readNumber(await rpc('replace', payload))
      checkResponse(count === records.length)
      return count
    }
  }
}
