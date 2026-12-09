import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, mock, test } from 'node:test'

import { PreconditionFailedError, Store } from '@edgeone/pages-blob'
import { compileScript, parse } from '@vue/compiler-sfc'
import { ref } from 'vue'

import * as blob from '../cloud-functions/api/_blobStore.js'
import { onRequest as counter } from '../cloud-functions/api/counter.js'
import { requestJson } from '../src/utils/requestJson.js'

const origin = 'https://review.example'
const originalCredential = process.env.PAGES_BLOB_DEPLOY_CREDENTIAL
let records, reads, writes, env

beforeEach(() => {
  process.env.PAGES_BLOB_DEPLOY_CREDENTIAL = randomUUID()
  records = new Map()
  reads = []
  writes = []
  env = { ADMIN_TOKEN: randomUUID() }

  mock.method(Store.prototype, 'get', async function (key) {
    reads.push(key)
    return structuredClone(records.get(key) ?? null)
  })
  mock.method(Store.prototype, 'setJSON', async function (key, value, options) {
    if (options?.onlyIfNew && records.has(key)) throw new PreconditionFailedError()
    writes.push(key)
    records.set(key, structuredClone(value))
  })
  mock.method(Store.prototype, 'delete', async function (key) {
    records.delete(key)
  })
})

afterEach(() => {
  mock.restoreAll()
  if (originalCredential === undefined) delete process.env.PAGES_BLOB_DEPLOY_CREDENTIAL
  else process.env.PAGES_BLOB_DEPLOY_CREDENTIAL = originalCredential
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
  const normalized = blob.normalizeDailyStats(overfullDaily)
  assert.equal(Object.keys(normalized).length, 30)
  assert.equal(Object.keys(normalized)[0], '2026-01-06')
})

test('list supports status filters and directory prefix filtering in one read', async () => {
  const now = Date.now()
  const staleTime = now - 35 * 24 * 60 * 60 * 1000
  records.set(blob.COUNTERS_DOC_KEY, {
    items: {
      'site-pv': { target: 'site-pv', time: 100, created_at: staleTime, updated_at: now },
      'site-uv': { target: 'site-uv', time: 50, created_at: staleTime, updated_at: now },
      '/': { target: '/', time: 30, created_at: staleTime, updated_at: now },
      '/posts/fresh/': { target: '/posts/fresh/', time: 10, created_at: now, updated_at: now },
      '/posts/old/': { target: '/posts/old/', time: 5, created_at: staleTime, updated_at: staleTime },
      'zero-custom': { target: 'zero-custom', time: 0, created_at: staleTime, updated_at: staleTime }
    },
    version: '2.1'
  })

  reads.length = 0
  const pagesRes = await call({ action: 'list', filter: 'pages', includeSummary: true }, adminHeaders())
  assert.equal(pagesRes.code, 0)
  assert.equal(pagesRes.data.total, 4)
  assert.equal(reads.filter((k) => k === blob.COUNTERS_DOC_KEY).length, 1)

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

test('batch_delete enforces auth, validates all targets before locking, and deletes prototype keys safely', async () => {
  const initialItems = Object.create(null)
  initialItems.keep = { target: 'keep', time: 5, created_at: 1, updated_at: 1 }
  initialItems.removeA = { target: 'removeA', time: 0, created_at: 1, updated_at: 1 }
  initialItems['__proto__'] = { target: '__proto__', time: 2, created_at: 1, updated_at: 1 }
  records.set(blob.COUNTERS_DOC_KEY, { items: initialItems, version: '2.1' })

  // Unauthenticated rejected without writes
  assert.equal((await call({ action: 'batch_delete', targets: ['removeA'] })).code, 1000)
  assert.equal(writes.length, 0)

  // Invalid inputs rejected without acquiring lock or writing
  for (const targets of [
    null,
    'removeA',
    ['removeA', ''],
    ['removeA', '   '],
    Array.from({ length: 101 }, (_, i) => `k-${i}`)
  ]) {
    assert.equal((await call({ action: 'batch_delete', targets }, adminHeaders())).code, 1000)
  }
  assert.equal(writes.length, 0)

  // Empty batch succeeds without acquiring lock
  const emptyRes = await call({ action: 'batch_delete', targets: [] }, adminHeaders())
  assert.equal(emptyRes.code, 0)
  assert.equal(emptyRes.data.deletedCount, 0)
  assert.equal(writes.length, 0)

  // Valid batch deduplicates and removes existing keys including __proto__
  const delRes = await call({
    action: 'batch_delete',
    targets: ['removeA', 'removeA', '__proto__', 'non-existent']
  }, adminHeaders())
  assert.equal(delRes.code, 0)
  assert.equal(delRes.data.deletedCount, 2)
  assert.deepEqual(Object.keys(records.get(blob.COUNTERS_DOC_KEY).items), ['keep'])
})

test('export_all and import_all round-trip daily buckets while remaining compatible with v2.1 backups without daily', async () => {
  await call({ action: 'batch_inc', requests: [{ target: 'site-pv' }, { target: '/docs/intro/' }] })
  const exported = await call({ action: 'export_all' }, adminHeaders())
  assert.equal(exported.code, 0)
  assert.equal(Object.values(exported.data.daily)[0].sitePv, 1)
  assert.equal(Object.values(exported.data.daily)[0].pageViews, 1)

  const snapshot = structuredClone(records.get(blob.COUNTERS_DOC_KEY))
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
    assert.deepEqual(records.get(blob.COUNTERS_DOC_KEY), snapshot)
  }

  // Round-trip with daily
  records.set(blob.COUNTERS_DOC_KEY, { items: {}, daily: {}, version: '2.1' })
  assert.equal((await call({ action: 'import_all', data: exported.data }, adminHeaders())).code, 0)
  assert.deepEqual(records.get(blob.COUNTERS_DOC_KEY).daily, exported.data.daily)

  // Legacy backup omitting daily imports cleanly
  assert.equal((await call({
    action: 'import_all',
    data: { counters: { '/legacy/': 9 } }
  }, adminHeaders())).code, 0)
  assert.deepEqual(records.get(blob.COUNTERS_DOC_KEY).daily, {})
  assert.equal(records.get(blob.COUNTERS_DOC_KEY).items['/legacy/'].time, 9)
})

test('ChallengeMaintenance triggers authenticated batch cleanup and aborts on unmount', async (t) => {
  const source = readFileSync(new URL('../src/components/dashboard/ChallengeMaintenance.vue', import.meta.url), 'utf8')
  const compiled = compileScript(parse(source).descriptor, { id: 'challenge-maintenance' }).content
    .replace(/^import .*$/gm, '')
    .replace('export default', 'return')

  const unmounted = []
  const component = new Function('onBeforeUnmount', 'ref', 'requestJson', compiled)(
    (fn) => unmounted.push(fn),
    ref,
    requestJson
  )
  const token = randomUUID()
  const state = component.setup({ token }, { expose() {}, emit() {} })

  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, auth: options.headers.Authorization })
    return Response.json({
      code: 0,
      data: { scanned: 25, deleted: 12, skipped: 13, failed: 0, hasMore: true }
    })
  })

  await state.runCleanup()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/maintenance/challenges')
  assert.equal(calls[0].auth, `Bearer ${token}`)
  assert.equal(state.result.value.deleted, 12)
  assert.equal(state.result.value.hasMore, true)
  assert.equal(state.error.value, '')

  unmounted.forEach((fn) => fn())
})

test('DataBackup CSV builder escapes spreadsheet formulas, quotes, and adds UTF-8 BOM', () => {
  const source = readFileSync(new URL('../src/components/dashboard/DataBackup.vue', import.meta.url), 'utf8')
  const compiled = compileScript(parse(source).descriptor, { id: 'data-backup' }).content
    .replace(/^import .*$/gm, '')
    .replace('export default', 'return')

  const unmounted = []
  const component = new Function('ref', 'onBeforeUnmount', 'ConfirmModal', 'requestJson', compiled)(
    ref,
    (fn) => unmounted.push(fn),
    {},
    async () => ({ code: 0 })
  )
  const state = component.setup({ token: randomUUID() }, { expose() {}, emit() {} })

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
