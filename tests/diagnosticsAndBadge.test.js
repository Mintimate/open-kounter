import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, mock, test } from 'node:test'

import {
  evaluateCounterOrigin,
  isTargetIgnored,
  matchIgnoredTarget,
  normalizeIgnoredTargets
} from '../cloud-functions/api/_counterValidation.js'
import { onRequest as badge, renderBadgeSvg } from '../cloud-functions/api/badge.js'
import { onRequest as counter } from '../cloud-functions/api/counter.js'
import { onRequest as challenges } from '../cloud-functions/api/maintenance/challenges.js'

const encodeKey = target => Buffer.from(target, 'utf16le').toString('hex')
let env, allowedDomains, ignoredTargets, lastChallengeCleanup, counts, incCalls

beforeEach(() => {
  env = {
    ADMIN_TOKEN: randomUUID(),
    OPEN_KOUNTER_CLEANUP_SECRET: randomBytes(32).toString('base64url'),
    MY_PG_URL: 'https://db.example',
    MY_PG_SECRET_KEY: randomUUID()
  }
  allowedDomains = ['*.mintimate.cn', 'mintimate.cn']
  ignoredTargets = ['/404', '/wp-admin/*', '*.php']
  lastChallengeCleanup = { at: 1700000000000, source: 'scheduled', scanned: 10, deleted: 4, skipped: 6, failed: 0, hasMore: false }
  counts = new Map([[encodeKey('site-pv'), { key: encodeKey('site-pv'), time: 12345, created_at: 1, updated_at: 2 }]])
  incCalls = []

  mock.method(globalThis, 'fetch', async (url, options) => {
    const { op, payload } = JSON.parse(options.body)
    if (url.endsWith('/open_kounter_auth_v1')) {
      if (op === 'get_state') {
        return Response.json({
          token: env.ADMIN_TOKEN,
          allowedDomains,
          ignoredTargets,
          lastChallengeCleanup,
          initializedAt: 1,
          updatedAt: 2,
          version: '3.0',
          passkeyCount: 1
        })
      }
      if (op === 'set_allowed_domains') {
        allowedDomains = payload.allowedDomains
        return Response.json(allowedDomains)
      }
      if (op === 'set_ignored_targets') {
        ignoredTargets = payload.ignoredTargets
        return Response.json(ignoredTargets)
      }
      if (op === 'cleanup_challenges') {
        return Response.json({ scanned: 2, deleted: 1, skipped: 1, failed: 0, hasMore: false })
      }
    }
    if (url.endsWith('/open_kounter_counters_v1')) {
      if (op === 'get') return Response.json(counts.get(payload.key) ?? null)
      if (op === 'inc') {
        incCalls.push(payload.keys)
        return Response.json(payload.keys.map((key) => {
          const prev = counts.get(key)
          const next = { key, time: (prev?.time ?? 0) + 1, created_at: prev?.created_at || payload.now, updated_at: payload.now }
          counts.set(key, next)
          return next.time
        }))
      }
    }
    throw new Error(`Unexpected fetch: ${url} ${op}`)
  })
})

afterEach(() => {
  mock.restoreAll()
})

const adminHeaders = () => ({ Authorization: `Bearer ${env.ADMIN_TOKEN}` })

test('ignored target rules validate patterns, protect reserved site counters, and filter inc/batch_inc without writing', async () => {
  assert.deepEqual(normalizeIgnoredTargets([' /404 ', '*.php', '/admin/*', '/404']), ['/404', '*.php', '/admin/*'])
  for (const bad of ['site-pv', 'site-uv', '*', 'a*b*c', '/a*b/', 'has space', '']) {
    assert.throws(() => normalizeIgnoredTargets([bad]))
  }
  assert.equal(matchIgnoredTarget('/wp-admin/install.php', ignoredTargets), '/wp-admin/*')
  assert.equal(matchIgnoredTarget('/shell.php', ignoredTargets), '*.php')
  assert.equal(isTargetIgnored('/posts/hello/', ignoredTargets), false)
  assert.equal(isTargetIgnored('site-pv', ignoredTargets), false)

  // Single inc on ignored target skips DB write
  const ignoredRes = await (await counter({
    env,
    request: new Request('https://counter.example/api/counter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://mintimate.cn' },
      body: JSON.stringify({ action: 'inc', target: '/wp-login.php' })
    })
  })).json()
  assert.deepEqual(ignoredRes, { code: 0, data: { target: '/wp-login.php', time: 0, ignored: true } })
  assert.equal(incCalls.length, 0)

  // batch_inc filters ignored targets while incrementing valid ones in order
  const batchRes = await (await counter({
    env,
    request: new Request('https://counter.example/api/counter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://blog.mintimate.cn' },
      body: JSON.stringify({
        action: 'batch_inc',
        requests: [{ target: 'site-pv' }, { target: '/404' }, { target: '/posts/1/' }, { target: '/xmlrpc.php' }]
      })
    })
  })).json()
  assert.equal(batchRes.code, 0)
  assert.deepEqual(batchRes.data, [
    { target: 'site-pv', time: 12346 },
    { target: '/404', time: 0, ignored: true },
    { target: '/posts/1/', time: 1 },
    { target: '/xmlrpc.php', time: 0, ignored: true }
  ])
  assert.equal(incCalls.length, 1)
  assert.equal(incCalls[0].length, 2)
})

test('diagnose endpoint evaluates origin allowlist, ignored targets, Passkey config, and cleanup status', async () => {
  assert.deepEqual(evaluateCounterOrigin('https://mintimate.cn', allowedDomains), {
    allowed: true, matchedRule: 'mintimate.cn', reason: 'matched'
  })
  assert.deepEqual(evaluateCounterOrigin('https://evil.example', allowedDomains), {
    allowed: false, matchedRule: null, reason: 'not_matched'
  })

  // Unauthenticated rejected
  const unauth = await (await counter({
    env,
    request: new Request('https://counter.example/api/counter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'diagnose' })
    })
  })).json()
  assert.equal(unauth.code, 1000)

  const res = await (await counter({
    env,
    request: new Request('https://counter.example/api/counter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...adminHeaders() },
      body: JSON.stringify({ action: 'diagnose', testOrigin: 'https://blog.mintimate.cn', testTarget: '/wp-login.php' })
    })
  })).json()
  assert.equal(res.code, 0)
  assert.deepEqual(res.data.originCheck, { allowed: true, matchedRule: '*.mintimate.cn', reason: 'matched' })
  assert.deepEqual(res.data.targetCheck, { ignored: true, matchedRule: '*.php' })
  assert.deepEqual(res.data.passkey, { rpId: 'counter.example', origin: 'https://counter.example', rpName: 'Open Kounter' })
  assert.equal(res.data.scheduledCleanupEnabled, true)
  assert.equal(res.data.lastChallengeCleanup.source, 'scheduled')
})

test('challenges status action returns persisted last cleanup record without executing cleanup', async () => {
  const res = await (await challenges({
    env,
    request: new Request('https://counter.example/api/maintenance/challenges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...adminHeaders() },
      body: JSON.stringify({ action: 'status' })
    })
  })).json()
  assert.equal(res.code, 0)
  assert.equal(res.data.scheduledEnabled, true)
  assert.deepEqual(res.data.lastCleanup, lastChallengeCleanup)
})

test('badge endpoint renders escaped SVG and Shields.io JSON with compact formatting', async () => {
  const svgRes = await badge({
    env,
    request: new Request('https://counter.example/api/badge?target=site-pv&label=%3Cscript%3E&color=emerald&style=pill&compact=1')
  })
  assert.equal(svgRes.status, 200)
  assert.match(svgRes.headers.get('Content-Type'), /^image\/svg\+xml/)
  const svg = await svgRes.text()
  assert.ok(svg.includes('&lt;script&gt;'))
  assert.equal(svg.includes('<script>'), false)
  assert.ok(svg.includes('12.3k'))
  assert.ok(svg.includes('#10b981'))
  assert.ok(svg.includes('rx="10"'))

  const jsonRes = await badge({
    env,
    request: new Request('https://counter.example/api/badge?target=site-pv&format=json&color=ff00aa')
  })
  assert.equal(jsonRes.status, 200)
  assert.deepEqual(await jsonRes.json(), {
    schemaVersion: 1,
    label: 'Visits',
    message: '12,345',
    color: '#ff00aa'
  })

  // Direct SVG renderer rejects invalid color back to default blue
  const fallback = renderBadgeSvg({ label: 'PV', message: '9', color: 'javascript:alert(1)' })
  assert.ok(fallback.includes('#3b82f6'))
})
