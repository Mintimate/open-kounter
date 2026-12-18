import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, mock, test } from 'node:test'

import { compileScript, parse } from '@vue/compiler-sfc'
import { ref } from 'vue'

import { formatStatsDayKey, validateDailyImport } from '../cloud-functions/api/_counterValidation.js'
import { onRequest as counter } from '../cloud-functions/api/counter.js'
import { requestJson } from '../src/utils/requestJson.js'

const origin = 'https://review.example'
const encodeKey = target => Buffer.from(target, 'utf16le').toString('hex')
const decodeKey = key => Buffer.from(key, 'hex').toString('utf16le')

let items, daily, allowedDomains, snapshotCalls, writeCalls, env

function seedCounters(map, initialDaily = {}) {
  items = new Map()
  for (const [target, rec] of Object.entries(map)) {
    items.set(encodeKey(target), { key: encodeKey(target), time: rec.time, created_at: rec.created_at, updated_at: rec.updated_at })
  }
  daily = structuredClone(initialDaily)
}

function recordDaily(keys, now) {
  const day = formatStatsDayKey(now)
  const bucket = daily[day] || { sitePv: 0, siteUv: 0, pageViews: 0 }
  for (const key of keys) {
    const target = decodeKey(key)
    if (target === 'site-pv') bucket.sitePv += 1
    else if (target === 'site-uv') bucket.siteUv += 1
    else bucket.pageViews += 1
  }
  daily[day] = bucket
}

beforeEach(() => {
  items = new Map()
  daily = {}
  allowedDomains = []
  snapshotCalls = 0
  writeCalls = 0
  env = {
    ADMIN_TOKEN: randomUUID(),
    MY_PG_URL: 'https://db.example',
    MY_PG_SECRET_KEY: randomUUID()
  }

  mock.method(globalThis, 'fetch', async (url, options) => {
    const { op, payload } = JSON.parse(options.body)
    if (url.endsWith('/open_kounter_auth_v1')) {
      if (op === 'get_state') {
        return Response.json({ token: env.ADMIN_TOKEN, allowedDomains, ignoredTargets: [], lastChallengeCleanup: null, initializedAt: 1, updatedAt: 1, version: '3.0', passkeyCount: 0 })
      }
      if (op === 'set_allowed_domains') {
        allowedDomains = payload.allowedDomains
        return Response.json(allowedDomains)
      }
      if (op === 'set_ignored_targets') {
        return Response.json(payload.ignoredTargets)
      }
      throw new Error(`Unexpected auth op: ${op}`)
    }
    if (url.endsWith('/open_kounter_counters_v1')) {
      if (op === 'get') return Response.json(items.get(payload.key) ?? null)
      if (op === 'inc') {
        writeCalls++
        const results = []
        for (const key of payload.keys) {
          const prev = items.get(key)
          const next = { key, time: (prev?.time ?? 0) + 1, created_at: prev?.created_at || payload.now, updated_at: payload.now }
          items.set(key, next)
          results.push(next.time)
        }
        recordDaily(payload.keys, payload.now)
        return Response.json(results)
      }
      if (op === 'set') {
        writeCalls++
        const prev = items.get(payload.key)
        const next = { key: payload.key, time: payload.value, created_at: prev?.created_at || payload.now, updated_at: payload.now }
        items.set(payload.key, next)
        return Response.json(next)
      }
      if (op === 'delete') {
        writeCalls++
        let deleted = 0
        for (const key of payload.keys) {
          if (items.delete(key)) deleted++
        }
        return Response.json(deleted)
      }
      if (op === 'snapshot') {
        snapshotCalls++
        return Response.json({ records: [...items.values()], daily: structuredClone(daily) })
      }
      if (op === 'replace') {
        writeCalls++
        items = new Map(payload.records.map(r => [r.key, r]))
        daily = structuredClone(payload.daily)
        return Response.json(payload.records.length)
      }
    }
    throw new Error(`Unexpected fetch: ${url} ${op}`)
  })
})

afterEach(() => {
  mock.restoreAll()
})

const adminHeaders = () => ({ Authorization: `Bearer ${env.ADMIN_TOKEN}` })

async function call(body, headers = {}) {
  const response = await counter({
    env,
    request: new Request(`${origin}/api/counter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, ...headers },
      body: JSON.stringify(body)
    })
  })
  return response.json()
}

test('inc and batch_inc record bounded daily buckets and summary aggregates trends and path groups', async () => {
  assert.equal((await call({ action: 'inc', target: 'site-pv' })).code, 0)
  assert.equal((await call({
    action: 'batch_inc',
    requests: [
      { target: 'site-pv' },
      { target: 'site-uv' },
      { target: '/' },
      { target: '/posts/a/' },
      { target: '/posts/b/' },
      { target: 'button-like' }
    ]
  })).code, 0)

  const summaryRes = await call({ action: 'summary' }, adminHeaders())
  assert.equal(summaryRes.code, 0)
  const summary = summaryRes.data

  assert.equal(summary.sitePv, 2)
  assert.equal(summary.siteUv, 1)
  assert.equal(summary.pvPerUv, 2)
  assert.equal(summary.totalPageViews, 4)
  assert.equal(summary.pageCounters, 4)
  assert.equal(summary.totalCounters, 6)
  assert.equal(summary.active24hCounters, 6)
  assert.equal(summary.active7dCounters, 6)
  assert.equal(summary.created7dCounters, 6)
  assert.equal(summary.today.sitePv, 2)
  assert.equal(summary.today.siteUv, 1)
  assert.equal(summary.today.pageViews, 4)
  assert.equal(summary.last7d.sitePv, 2)
  assert.equal(summary.last7d.pageViews, 4)
  assert.equal(summary.dailyTrend.length, 14)
  assert.deepEqual(summary.dailyTrend.at(-1), summary.today)

  const byPrefix = Object.fromEntries(summary.pathGroups.map((g) => [g.prefix, g]))
  assert.equal(byPrefix['/posts/'].count, 2)
  assert.equal(byPrefix['/posts/'].pages, 2)
  assert.equal(byPrefix['/posts/'].share, 50)
  assert.equal(byPrefix['/'].count, 1)
  assert.equal(byPrefix['__custom__'].count, 1)

  // Daily stats prune to at most 30 days
  const overfullDaily = Object.fromEntries(
    Array.from({ length: 35 }, (_, idx) => {
      const day = new Date(Date.UTC(2026, 0, idx + 1)).toISOString().slice(0, 10)
      return [day, { sitePv: idx + 1, siteUv: 1, pageViews: 2 }]
    })
  )
  const normalized = validateDailyImport(overfullDaily)
  assert.equal(Object.keys(normalized).length, 30)
  assert.equal(Object.keys(normalized)[0], '2026-01-06')
})

test('list supports status filters and directory prefix filtering in one read', async () => {
  const now = Date.now()
  const staleTime = now - 35 * 24 * 60 * 60 * 1000
  seedCounters({
    'site-pv': { time: 100, created_at: staleTime, updated_at: now },
    'site-uv': { time: 50, created_at: staleTime, updated_at: now },
    '/': { time: 30, created_at: staleTime, updated_at: now },
    '/posts/fresh/': { time: 10, created_at: now, updated_at: now },
    '/posts/old/': { time: 5, created_at: staleTime, updated_at: staleTime },
    'zero-custom': { time: 0, created_at: staleTime, updated_at: staleTime }
  })

  snapshotCalls = 0
  const pagesRes = await call({ action: 'list', filter: 'pages', includeSummary: true }, adminHeaders())
  assert.equal(pagesRes.code, 0)
  assert.equal(pagesRes.data.total, 4)
  assert.equal(snapshotCalls, 1)

  assert.equal((await call({ action: 'list', filter: 'site' }, adminHeaders())).data.total, 2)
  assert.equal((await call({ action: 'list', filter: 'active24h' }, adminHeaders())).data.total, 4)
  assert.equal((await call({ action: 'list', filter: 'stale' }, adminHeaders())).data.total, 2)
  assert.equal((await call({ action: 'list', filter: 'zero' }, adminHeaders())).data.total, 1)

  const postsPrefix = await call({ action: 'list', prefix: '/posts/' }, adminHeaders())
  assert.deepEqual(postsPrefix.data.items.map((i) => i.target).sort(), ['/posts/fresh/', '/posts/old/'])

  const rootPrefix = await call({ action: 'list', prefix: '/' }, adminHeaders())
  assert.deepEqual(rootPrefix.data.items.map((i) => i.target), ['/'])

  const customPrefix = await call({ action: 'list', prefix: '__custom__' }, adminHeaders())
  assert.deepEqual(customPrefix.data.items.map((i) => i.target), ['zero-custom'])
})

test('batch_delete enforces auth, validates all targets before writing, and deletes prototype keys safely', async () => {
  const initial = Object.create(null)
  initial.keep = { time: 5, created_at: 1, updated_at: 1 }
  initial.removeA = { time: 0, created_at: 1, updated_at: 1 }
  initial['__proto__'] = { time: 2, created_at: 1, updated_at: 1 }
  seedCounters(initial)

  assert.equal((await call({ action: 'batch_delete', targets: ['removeA'] })).code, 1000)
  assert.equal(writeCalls, 0)

  for (const targets of [
    null,
    'removeA',
    ['removeA', ''],
    ['removeA', '   '],
    Array.from({ length: 101 }, (_, i) => `k-${i}`)
  ]) {
    assert.equal((await call({ action: 'batch_delete', targets }, adminHeaders())).code, 1000)
  }
  assert.equal(writeCalls, 0)

  const emptyRes = await call({ action: 'batch_delete', targets: [] }, adminHeaders())
  assert.equal(emptyRes.code, 0)
  assert.equal(emptyRes.data.deletedCount, 0)
  assert.equal(writeCalls, 0)

  const delRes = await call({
    action: 'batch_delete',
    targets: ['removeA', 'removeA', '__proto__', 'non-existent']
  }, adminHeaders())
  assert.equal(delRes.code, 0)
  assert.equal(delRes.data.deletedCount, 2)
  assert.deepEqual([...items.keys()].map(decodeKey), ['keep'])
})

test('export_all and import_all round-trip daily buckets while remaining compatible with v2.1 backups without daily', async () => {
  await call({ action: 'batch_inc', requests: [{ target: 'site-pv' }, { target: '/docs/intro/' }] })
  const exported = await call({ action: 'export_all' }, adminHeaders())
  assert.equal(exported.code, 0)
  assert.equal(Object.values(exported.data.daily)[0].sitePv, 1)
  assert.equal(Object.values(exported.data.daily)[0].pageViews, 1)

  const savedItems = new Map(items)
  const savedDaily = structuredClone(daily)
  for (const invalidDaily of [
    [],
    'bad',
    { 'not-a-date': { sitePv: 1 } },
    { '2026-02-30': { sitePv: 1 } },
    { '2026-12-06': { sitePv: -1 } },
    { '2026-12-06': [] }
  ]) {
    const badRes = await call({
      action: 'import_all',
      data: { counters: { page: 1 }, daily: invalidDaily }
    }, adminHeaders())
    assert.equal(badRes.code, 1000)
    assert.deepEqual(items, savedItems)
    assert.deepEqual(daily, savedDaily)
  }

  seedCounters({}, {})
  assert.equal((await call({ action: 'import_all', data: exported.data }, adminHeaders())).code, 0)
  assert.deepEqual(daily, exported.data.daily)

  assert.equal((await call({
    action: 'import_all',
    data: { counters: { '/legacy/': 9 } }
  }, adminHeaders())).code, 0)
  assert.deepEqual(daily, {})
  assert.equal(items.get(encodeKey('/legacy/')).time, 9)
})

test('ChallengeMaintenance triggers authenticated batch cleanup and aborts on unmount', async (t) => {
  const source = readFileSync(new URL('../src/components/dashboard/ChallengeMaintenance.vue', import.meta.url), 'utf8')
  const compiled = compileScript(parse(source).descriptor, { id: 'challenge-maintenance' }).content
    .replace(/^import .*$/gm, '')
    .replace('export default', 'return')

  const mounted = []
  const unmounted = []
  const component = new Function('onBeforeUnmount', 'onMounted', 'ref', 'requestJson', compiled)(
    (fn) => unmounted.push(fn),
    (fn) => mounted.push(fn),
    ref,
    requestJson
  )
  const token = randomUUID()
  const state = component.setup({ token }, { expose() {}, emit() {} })

  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body)
    calls.push({ url, auth: options.headers.Authorization, action: body.action })
    if (body.action === 'status') {
      return Response.json({
        code: 0,
        data: { scheduledEnabled: true, lastCleanup: { at: 1700000000000, source: 'scheduled', scanned: 5, deleted: 3 } }
      })
    }
    return Response.json({
      code: 0,
      data: { scanned: 25, deleted: 12, skipped: 13, failed: 0, hasMore: true }
    })
  })

  await Promise.all(mounted.map((fn) => fn()))
  assert.equal(state.scheduledEnabled.value, true)
  assert.equal(state.lastCleanup.value.source, 'scheduled')

  await state.runCleanup()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, '/api/maintenance/challenges')
  assert.equal(calls[1].auth, `Bearer ${token}`)
  assert.equal(state.result.value.deleted, 12)
  assert.equal(state.result.value.hasMore, true)
  assert.equal(state.lastCleanup.value.source, 'manual')
  assert.equal(state.error.value, '')

  unmounted.forEach((fn) => fn())
})

function setupDataBackup(t) {
  const source = readFileSync(new URL('../src/components/dashboard/DataBackup.vue', import.meta.url), 'utf8')
  const compiled = compileScript(parse(source).descriptor, { id: 'data-backup' }).content
    .replace(/^import .*$/gm, '')
    .replace('export default', 'return')

  class TestFileReader {
    readAsText(file) {
      this.onload({ target: { result: file.contents } })
    }
  }
  const component = new Function('ref', 'onBeforeUnmount', 'ConfirmModal', 'requestJson', 'FileReader', compiled)(
    ref, (fn) => t.after(fn), {}, requestJson, TestFileReader
  )
  return component.setup({ token: randomUUID() }, { expose() {}, emit() {} })
}

function selectBackupFile(state, contents) {
  state.handleFileChange({ target: { files: [{ contents }], value: 'backup.json' } })
}

test('DataBackup imports counter records and daily history, preserving an omitted or explicit domain list', async t => {
  const state = setupDataBackup(t)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/counter')
    assert.equal(options.method, 'POST')
    requests.push(JSON.parse(options.body))
    return Response.json({ code: 0, data: { imported: 1 } })
  })

  const counters = { '/page/': { target: '/page/', time: 57, created_at: 10, updated_at: 20 } }
  const dailyBucket = { '2026-12-08': { sitePv: 7, siteUv: 3, pageViews: 5 } }
  for (const file of [
    { version: '2.1', items: counters, daily: dailyBucket, updatedAt: 20 },
    { counters, daily: dailyBucket },
    { counters, daily: dailyBucket, allowedDomains: ['https://example.com'], ignoredTargets: ['/draft/*'] },
    { counters, daily: dailyBucket, allowedDomains: [], ignoredTargets: [] }
  ]) {
    const priorRequests = requests.length
    selectBackupFile(state, JSON.stringify(file))
    assert.equal(state.errorMessage.value, '')
    assert.equal(state.showImportModal.value, true)
    assert.equal(requests.length, priorRequests)

    await state.executeImport()
    assert.equal(requests.length, priorRequests + 1)
    const { action, data } = requests.at(-1)
    assert.equal(action, 'import_all')
    assert.deepEqual(data.counters, counters)
    assert.deepEqual(data.daily, dailyBucket)
    assert.equal(Object.hasOwn(data, 'allowedDomains'), Object.hasOwn(file, 'allowedDomains'))
    assert.deepEqual(data.allowedDomains, file.allowedDomains)
    assert.deepEqual(data.ignoredTargets, file.ignoredTargets)
    assert.equal(state.showImportModal.value, false)
  }
})

test('DataBackup leaves confirmation closed for malformed or unrecognized files', t => {
  const state = setupDataBackup(t)
  for (const contents of [
    '{', 'null', '{}', '{"unrecognized":{}}', '{"version":"2.1","items":[]}',
    '{"version":"2.1","items":{},"daily":[]}', '{"version":"unknown","items":{}}',
    '{"counters":null,"allowedDomains":[]}', '{"counters":{},"allowedDomains":"example.com"}',
    '{"counters":{},"ignoredTargets":42}'
  ]) {
    selectBackupFile(state, contents)
    assert.equal(state.showImportModal.value, false, contents)
    assert.equal(state.importData.value, null, contents)
    assert.ok(state.errorMessage.value, contents)
  }
})

test('DataBackup CSV builder escapes spreadsheet formulas, quotes, and adds UTF-8 BOM', t => {
  const state = setupDataBackup(t)

  const csv = state.buildCountersCsv({
    '=SUM(1,2)': { time: 5, created_at: 0, updated_at: 0 },
    '/path,with"quote': { time: 10, created_at: 1700000000000, updated_at: 1700000000000 }
  })

  assert.equal(csv.startsWith('\uFEFFtarget,count,created_at,updated_at,created_iso,updated_iso\r\n'), true)
  const lines = csv.slice(1).split('\r\n')
  assert.equal(lines.length, 3)
  assert.match(lines[1], /^"\/path,with""quote",10,1700000000000,1700000000000,/)
  assert.match(lines[2], /^"'=SUM\(1,2\)",5,0,0,,$/)
})
