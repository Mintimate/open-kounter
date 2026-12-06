import {
  deleteCounterRecord,
  deleteCounterRecordsBatch,
  formatStatsDayKey,
  getCounterRecord,
  listRecentDayKeys,
  loadCountersDocument,
  loadSystemState,
  normalizeCounterRecord,
  recordDailyCounterIncrement,
  replaceAllCounterRecords,
  updateCountersDocument,
  updateCounterRecord,
  updateSystemState
} from './_blobStore.js'
import {
  createStore,
  jsonResponse,
  optionsResponse,
  requireAuth,
  RES_CODE,
  successResponse
} from './_api.js'
import {
  isCounterOriginAllowed,
  normalizeAllowedDomains,
  validateCounterTarget,
  validateCounterValue
} from './_counterValidation.js'
import { importLegacyBundle, migrateFromLegacy } from './_legacyMigration.js'

const STALE_COUNTER_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
const STALE_COUNTER_MS = STALE_COUNTER_DAYS * DAY_MS
const ACTIVE_24H_MS = DAY_MS
const ACTIVE_7D_MS = 7 * DAY_MS
const SUMMARY_LIST_LIMIT = 8
const PATH_GROUP_LIMIT = 6
const TREND_DAYS = 14
const SITE_COUNTER_TARGETS = new Set(['site-pv', 'site-uv'])
const SORT_FIELDS = new Set(['count', 'created_at', 'target', 'updated_at'])
const FILTER_MODES = new Set(['all', 'pages', 'site', 'active24h', 'stale', 'zero'])
const MAX_BATCH_SIZE = 100

export async function onRequest(context) {
  const { request, env } = context

  if (request.method === 'OPTIONS') {
    return optionsResponse(request)
  }

  const store = createStore(context)

  try {
    const url = new URL(request.url)

    if (request.method === 'GET') {
      const target = validateCounterTarget(url.searchParams.get('target'))

      const data = await getCounterRecord(store, target)
      return successResponse(request, {
        time: data ? data.time : 0,
        target,
        created_at: data ? data.created_at : 0,
        updated_at: data ? data.updated_at : 0
      })
    }

    if (request.method !== 'POST') {
      throw new Error('Method not allowed')
    }

    const body = await request.json()
    const { action, target, requests, value, legacyToken, legacyBundle } = body

    if (action === 'inc') {
      validateCounterTarget(target)

      if (!await checkOriginAllowed(request, store)) {
        throw new Error('Origin not allowed')
      }

      const next = await incrementCounter(store, target)
      return successResponse(request, { time: next.time, target })
    }

    if (action === 'set') {
      await requireAuth(request, store, env)
      validateCounterTarget(target)
      const parsedValue = validateCounterValue(value)

      const next = await updateCounterRecord(store, target, (current) => {
        const now = Date.now()
        return {
          target,
          time: parsedValue,
          created_at: current?.created_at || now,
          updated_at: now
        }
      })

      return successResponse(request, {
        time: next.time,
        target,
        updated_at: next.updated_at
      })
    }

    if (action === 'delete') {
      await requireAuth(request, store, env)
      validateCounterTarget(target)

      await deleteCounterRecord(store, target)
      return successResponse(request, { deleted: true, target })
    }

    if (action === 'batch_delete') {
      await requireAuth(request, store, env)
      const result = await deleteCounterRecordsBatch(store, body.targets)
      return successResponse(request, {
        deleted: true,
        deletedCount: result.deletedCount,
        targets: result.targets
      })
    }

    if (action === 'summary') {
      await requireAuth(request, store, env)
      const document = await loadCountersDocument(store)
      const counters = Object.values(document.items)
      return successResponse(request, createCounterSummary(counters, document.daily))
    }

    if (action === 'list') {
      await requireAuth(request, store, env)
      const now = Date.now()
      const page = Math.max(1, Number.parseInt(body.page, 10) || 1)
      const pageSize = Math.min(100, Math.max(1, Number.parseInt(body.pageSize, 10) || 20))
      const query = String(body.query || '').trim().toLocaleLowerCase()
      const filter = FILTER_MODES.has(body.filter) ? body.filter : 'all'
      const prefix = typeof body.prefix === 'string' ? body.prefix.trim() : ''
      const sortBy = SORT_FIELDS.has(body.sortBy) ? body.sortBy : 'updated_at'
      const sortOrder = body.sortOrder === 'asc' ? 'asc' : 'desc'
      const document = await loadCountersDocument(store)
      const counters = Object.values(document.items)
      const filteredCounters = counters
        .filter((item) => matchesCounterFilter(item, filter, now))
        .filter((item) => !prefix || matchesPathPrefix(item.target, prefix))
        .filter((item) => !query || item.target.toLocaleLowerCase().includes(query))
        .sort(createCounterComparator(sortBy, sortOrder))
      const total = filteredCounters.length
      const start = (page - 1) * pageSize
      const items = filteredCounters.slice(start, start + pageSize).map(toCounterListItem)

      return successResponse(request, {
        items,
        total,
        allTotal: counters.length,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
        query,
        filter,
        prefix,
        sortBy,
        sortOrder,
        ...(body.includeSummary === true ? { summary: createCounterSummary(counters, document.daily, now) } : {})
      })
    }

    if (action === 'get_config') {
      const { state } = await requireAuth(request, store, env)
      return successResponse(request, {
        allowedDomains: state.allowedDomains
      })
    }

    if (action === 'set_config') {
      await requireAuth(request, store, env)
      const allowedDomains = normalizeAllowedDomains(body.allowedDomains)

      const state = await updateSystemState(store, (current) => ({
        ...current,
        allowedDomains,
        updatedAt: Date.now()
      }))

      return successResponse(request, {
        allowedDomains: state.allowedDomains
      })
    }

    if (action === 'export_all') {
      const { state } = await requireAuth(request, store, env)
      const document = await loadCountersDocument(store)
      const counters = Object.values(document.items)

      return successResponse(request, {
        counters: Object.fromEntries(counters.map((item) => [item.target, item])),
        daily: document.daily,
        allowedDomains: state.allowedDomains,
        timestamp: Date.now(),
        version: '2.0'
      })
    }

    if (action === 'import_all') {
      await requireAuth(request, store, env)
      if (!body.data || !body.data.counters) {
        throw new Error('Invalid import data')
      }

      const allowedDomains = body.data.allowedDomains === undefined
        ? undefined : normalizeAllowedDomains(body.data.allowedDomains)
      const imported = await replaceAllCounterRecords(store, body.data.counters, body.data.daily)
      if (allowedDomains !== undefined) {
        await updateSystemState(store, (current) => ({
          ...current,
          allowedDomains,
          updatedAt: Date.now()
        }))
      }

      return successResponse(request, { imported })
    }

    if (action === 'migrate_legacy') {
      const auth = await requireAuth(request, store, env)
      const migration = legacyBundle
        ? await importLegacyBundle(store, env, legacyBundle)
        : await migrateFromLegacy(request, env, store, legacyToken || body.token || auth.token)
      return successResponse(request, migration)
    }

    if (action === 'batch_inc') {
      const targets = validateBatchTargets(requests)

      if (!await checkOriginAllowed(request, store)) {
        throw new Error('Origin not allowed')
      }

      const results = await incrementCountersBatch(store, targets)

      return successResponse(request, results)
    }

    if (target !== undefined) {
      validateCounterTarget(target)
      const data = await getCounterRecord(store, target)
      return successResponse(request, {
        time: data ? data.time : 0,
        target
      })
    }

    throw new Error('Unknown action')
  } catch (error) {
    return jsonResponse(request, {
      code: RES_CODE.FAIL,
      message: error.message
    })
  }
}

async function incrementCounter(store, target) {
  validateCounterTarget(target)
  let updatedRecord = null
  await updateCountersDocument(store, (current) => {
    const now = Date.now()
    const currentRecord = Object.hasOwn(current.items, target) ? current.items[target] : null
    const nextRecord = normalizeCounterRecord(target, {
      target,
      time: validateCounterValue(validateCounterValue(currentRecord?.time ?? 0) + 1),
      created_at: currentRecord?.created_at || now,
      updated_at: now
    })
    const nextItems = { ...current.items }
    Object.defineProperty(nextItems, target, {
      value: nextRecord, enumerable: true, configurable: true, writable: true
    })
    updatedRecord = nextRecord
    return {
      ...current,
      items: nextItems,
      daily: recordDailyCounterIncrement(current.daily, [target], now),
      updatedAt: now
    }
  })
  return updatedRecord
}

function validateBatchTargets(requests) {
  if (!Array.isArray(requests) || requests.length > MAX_BATCH_SIZE) {
    throw new Error(`requests must be an array with at most ${MAX_BATCH_SIZE} items`)
  }
  return requests.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid batch item')
    const target = item.target !== undefined ? item.target
      : typeof item.path === 'string' ? item.path.match(/\/classes\/Counter\/(.+)$/)?.[1] : undefined
    return validateCounterTarget(target)
  })
}

async function incrementCountersBatch(store, targets) {
  if (targets.length === 0) return []
  const results = []
  await updateCountersDocument(store, (current) => {
    const now = Date.now()
    const next = {
      ...current,
      items: {
        ...current.items
      },
      updatedAt: now
    }

    for (const target of targets) {
      const record = Object.hasOwn(next.items, target) ? next.items[target] : {
        target,
        time: 0,
        created_at: now,
        updated_at: now
      }

      const updated = {
        target,
        time: validateCounterValue(validateCounterValue(record.time) + 1),
        created_at: record.created_at || now,
        updated_at: now
      }

      Object.defineProperty(next.items, target, {
        value: updated, enumerable: true, configurable: true, writable: true
      })
      results.push({
        target,
        time: updated.time
      })
    }

    next.daily = recordDailyCounterIncrement(current.daily, targets, now)
    return next
  })

  return results
}

function createCounterSummary(counters, daily = {}, now = Date.now()) {
  const sitePv = counters.find((item) => item.target === 'site-pv')?.time || 0
  const siteUv = counters.find((item) => item.target === 'site-uv')?.time || 0
  const pageCounters = counters.filter((item) => !SITE_COUNTER_TARGETS.has(item.target))
  const totalPageViews = pageCounters.reduce((sum, item) => sum + Math.max(0, Number(item.time) || 0), 0)
  const pvPerUv = siteUv > 0 ? Math.round((sitePv / siteUv) * 100) / 100 : 0
  const latestUpdatedAt = counters.reduce(
    (latest, item) => Math.max(latest, Number(item.updated_at) || 0),
    0
  )
  const staleBefore = now - STALE_COUNTER_MS
  const active24hAfter = now - ACTIVE_24H_MS
  const active7dAfter = now - ACTIVE_7D_MS

  const topPages = selectTopCounters(pageCounters, 'count')
  const recentlyActive = selectTopCounters(pageCounters, 'updated_at')
  const pathGroups = summarizePathGroups(pageCounters, totalPageViews)
  const dailyTrend = buildDailyTrend(daily, now)
  const todayKey = formatStatsDayKey(now)
  const todayBucket = dailyTrend.find((entry) => entry.date === todayKey) || {
    date: todayKey,
    sitePv: 0,
    siteUv: 0,
    pageViews: 0
  }
  const last7dEntries = dailyTrend.slice(-7)
  const last7d = last7dEntries.reduce((acc, entry) => ({
    sitePv: acc.sitePv + entry.sitePv,
    siteUv: acc.siteUv + entry.siteUv,
    pageViews: acc.pageViews + entry.pageViews
  }), { sitePv: 0, siteUv: 0, pageViews: 0 })

  return {
    sitePv,
    siteUv,
    totalPageViews,
    pvPerUv,
    totalCounters: counters.length,
    pageCounters: pageCounters.length,
    active24hCounters: counters.filter((item) => item.updated_at && item.updated_at >= active24hAfter).length,
    active7dCounters: counters.filter((item) => item.updated_at && item.updated_at >= active7dAfter).length,
    created7dCounters: counters.filter((item) => item.created_at && item.created_at >= active7dAfter).length,
    staleCounters: counters.filter((item) => !item.updated_at || item.updated_at < staleBefore).length,
    zeroCounters: counters.filter((item) => !item.time || item.time <= 0).length,
    staleAfterDays: STALE_COUNTER_DAYS,
    latestUpdatedAt,
    generatedAt: now,
    today: todayBucket,
    last7d,
    dailyTrend,
    pathGroups,
    topPages,
    recentlyActive
  }
}

function buildDailyTrend(daily, now) {
  const safeDaily = daily && typeof daily === 'object' ? daily : {}
  return listRecentDayKeys(TREND_DAYS, now).map((date) => {
    const bucket = Object.hasOwn(safeDaily, date) ? safeDaily[date] : null
    return {
      date,
      sitePv: Math.max(0, Number(bucket?.sitePv) || 0),
      siteUv: Math.max(0, Number(bucket?.siteUv) || 0),
      pageViews: Math.max(0, Number(bucket?.pageViews) || 0)
    }
  })
}

function resolvePathGroup(target) {
  if (!target.startsWith('/')) {
    return { prefix: '__custom__', label: '自定义 Key' }
  }
  const segments = target.split('/').filter(Boolean)
  if (segments.length === 0) {
    return { prefix: '/', label: '/ (首页)' }
  }
  const prefix = `/${segments[0]}/`
  return { prefix, label: prefix }
}

function matchesPathPrefix(target, prefix) {
  if (SITE_COUNTER_TARGETS.has(target)) return false
  return resolvePathGroup(target).prefix === prefix
}

function matchesCounterFilter(item, filter, now) {
  if (filter === 'pages') return !SITE_COUNTER_TARGETS.has(item.target)
  if (filter === 'site') return SITE_COUNTER_TARGETS.has(item.target)
  if (filter === 'active24h') return Boolean(item.updated_at && item.updated_at >= now - ACTIVE_24H_MS)
  if (filter === 'stale') return Boolean(!item.updated_at || item.updated_at < now - STALE_COUNTER_MS)
  if (filter === 'zero') return Boolean(!item.time || item.time <= 0)
  return true
}

function summarizePathGroups(pageCounters, totalPageViews) {
  if (pageCounters.length === 0) return []
  const groups = new Map()
  for (const item of pageCounters) {
    const { prefix, label } = resolvePathGroup(item.target)
    const count = Math.max(0, Number(item.time) || 0)
    const current = groups.get(prefix) || { prefix, label, count: 0, pages: 0 }
    current.count += count
    current.pages += 1
    groups.set(prefix, current)
  }

  return [...groups.values()]
    .sort((left, right) => (right.count - left.count) || (right.pages - left.pages) || left.prefix.localeCompare(right.prefix))
    .slice(0, PATH_GROUP_LIMIT)
    .map((group) => ({
      ...group,
      share: totalPageViews > 0 ? Math.round((group.count / totalPageViews) * 1000) / 10 : 0
    }))
}

function selectTopCounters(counters, sortBy) {
  const compare = createCounterComparator(sortBy, 'desc')
  const selected = []
  for (const item of counters) {
    const index = selected.findIndex((current) => compare(item, current) < 0)
    if (index >= 0) selected.splice(index, 0, item)
    else if (selected.length < SUMMARY_LIST_LIMIT) selected.push(item)
    if (selected.length > SUMMARY_LIST_LIMIT) selected.pop()
  }
  return selected.map(toCounterListItem)
}

function createCounterComparator(sortBy, sortOrder) {
  const direction = sortOrder === 'asc' ? 1 : -1

  return (left, right) => {
    if (sortBy === 'target') {
      const targetResult = left.target.localeCompare(right.target)
      return targetResult === 0 ? 0 : targetResult * direction
    }

    const leftValue = sortBy === 'count' ? Number(left.time) || 0 : Number(left[sortBy]) || 0
    const rightValue = sortBy === 'count' ? Number(right.time) || 0 : Number(right[sortBy]) || 0
    if (leftValue === rightValue) {
      return left.target.localeCompare(right.target)
    }
    return (leftValue - rightValue) * direction
  }
}

function toCounterListItem(item) {
  return {
    target: item.target,
    count: item.time,
    created_at: item.created_at,
    updated_at: item.updated_at
  }
}

async function checkOriginAllowed(request, store) {
  const origin = request.headers.get('origin')
  if (!origin) {
    return true
  }

  const state = await loadSystemState(store)
  return isCounterOriginAllowed(origin, state.allowedDomains)
}

export default { onRequest }
