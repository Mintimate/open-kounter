import {
  deleteCounterRecordsBatch, getCounterRecord, loadCountersDocument, recordDailyCounterIncrement,
  replaceAllCounterRecords, updateCounterRecord, updateCountersDocument
} from './_blobStore.js'
import { validateCounterValue } from './_counterValidation.js'
import { createPostgresCounters } from './_postgresCounters.js'
import { storageMode } from './_postgresRpc.js'

async function incrementBlobCounters(store, targets) {
  if (targets.length === 0) return []
  const results = []
  await updateCountersDocument(store, current => {
    const now = Date.now()
    const items = Object.assign(Object.create(null), current.items)
    for (const target of targets) {
      const previous = items[target]
      const time = validateCounterValue(validateCounterValue(previous?.time ?? 0) + 1)
      items[target] = { target, time, created_at: previous?.created_at || now, updated_at: now }
      results.push({ target, time })
    }
    return { ...current, items, daily: recordDailyCounterIncrement(current.daily, targets, now), updatedAt: now }
  })
  return results
}

export function createCounterStore(store, env) {
  if (storageMode(env) === 'postgresql') return createPostgresCounters(env)
  return {
    get: target => getCounterRecord(store, target),
    increment: targets => incrementBlobCounters(store, targets),
    set: (target, value) => updateCounterRecord(store, target, current => {
      const now = Date.now()
      return { target, time: value, created_at: current?.created_at || now, updated_at: now }
    }),
    delete: targets => deleteCounterRecordsBatch(store, targets),
    snapshot: () => loadCountersDocument(store),
    replace: (counters, daily) => replaceAllCounterRecords(store, counters, daily)
  }
}
