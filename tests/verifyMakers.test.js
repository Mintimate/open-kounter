import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { verifyMakersDeployment } from '../scripts/verify-makers.mjs'

const signature = randomUUID()
const privateText = randomUUID()
const site = `https://counter.example/?sign=${signature}%2B%2F%3D&expires=123`
const target = '__open_kounter_probe__'
const names = ['home', 'auth', 'passkey', 'counter']
const admin = { hasAdminToken: true, initialized: true }
const home = () => new Response('<title>Open Kounter Admin</title><div id="app"></div>', {
  headers: { 'Content-Type': 'text/html; charset=utf-8' }
})
const success = data => Response.json({ code: 0, data })
const replies = {
  '/': home,
  '/api/auth': () => success(admin),
  '/api/passkey': () => success({ enabled: false, count: 0 }),
  '/api/counter': () => success({ target, time: 0 })
}

function assertRedacted(value) {
  for (const secret of [signature, privateText]) assert.equal(value.includes(secret), false)
}

test('fresh Makers deployment verification preserves signed access and only reads public state', async () => {
  const calls = []
  const result = await verifyMakersDeployment(site, async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    calls.push(url.pathname)
    assert.equal(url.origin, new URL(site).origin)
    assert.equal(request.redirect, 'error')
    assert.ok((init?.signal ?? input.signal) instanceof AbortSignal)
    assert.equal(request.headers.has('Authorization'), false)
    const status = ['/api/auth', '/api/passkey'].includes(url.pathname)
    assert.equal(request.method, status ? 'POST' : 'GET')
    if (status) assert.deepEqual(await request.json(), { action: 'get_status' })
    const expected = new URL(site).searchParams
    if (url.pathname === '/api/counter') expected.append('target', target)
    assert.deepEqual([...url.searchParams].sort(), [...expected].sort())
    return replies[url.pathname]()
  })
  assert.deepEqual(calls.sort(), Object.keys(replies).sort())
  assert.equal(result.ok, true)
  for (const name of names) assert.equal(result.checks[name].ok, true)
  assertRedacted(JSON.stringify(result))
})

test('bad responses and connection errors fail the affected check without leaking private data', async () => {
  for (const [name, reply] of [
    ['home', () => new Response(privateText, { status: 403 })],
    ['home', () => new Response(privateText, { headers: { 'Content-Type': 'text/html' } })],
    ['auth', () => Response.json({ code: 1000, message: privateText, data: admin })],
    ['auth', () => success({ hasAdminToken: false, initialized: true })],
    ['auth', () => success({ hasAdminToken: true, initialized: false })],
    ['passkey', home],
    ['passkey', () => success({ enabled: true, count: 1 })],
    ['counter', () => success({ target: privateText, time: 0 })],
    ['counter', () => success({ target, time: 1 })],
    ['counter', () => { throw new Error(`Failed to fetch ${site}: ${privateText}`) }]
  ]) {
    const path = name === 'home' ? '/' : `/api/${name}`
    const result = await verifyMakersDeployment(site, async input => {
      const { pathname } = new URL(input instanceof Request ? input.url : input)
      return pathname === path ? reply() : replies[pathname]()
    })
    assert.equal(result.ok, false, name)
    for (const key of names) assert.equal(result.checks[key].ok, key !== name, key)
    assertRedacted(JSON.stringify(result))
  }
})

test('database setup failures distinguish a missing binding from missing migrations', async () => {
  for (const [message, expected] of [
    ['PostgreSQL configuration is incomplete', /MY_PG/],
    ['PostgreSQL schema is not initialized', /迁移/]
  ]) {
    const result = await verifyMakersDeployment('https://counter.example', async input =>
      new URL(input).pathname === '/' ? home() : Response.json({ code: 1000, message })
    )
    assert.equal(result.ok, false)
    assert.match(result.checks.auth.hint, expected)
    assert.match(result.checks.counter.hint, expected)
  }
})

test('CLI rejects signed URLs in arguments without echoing them', () => {
  const script = fileURLToPath(new URL('../scripts/verify-makers.mjs', import.meta.url))
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, site], { encoding: 'utf8', env: {} })
  assert.equal(status, 1)
  assert.match(stderr, /EDGEONE_DEPLOY_URL/)
  assertRedacted(stdout + stderr)
})

test('invalid deployment URLs are rejected before any request', async t => {
  const fetch = t.mock.fn()
  for (const url of [
    site.replace('https:', 'http:'), site.replace('//', '//user:pass@'), site.replace('/?', '/sub/?'),
    `${site}#fragment`, `${site}&target=site-pv`, `invalid?${signature}`
  ]) {
    await assert.rejects(verifyMakersDeployment(url, fetch), error => {
      assertRedacted(String(error))
      return true
    })
  }
  assert.equal(fetch.mock.callCount(), 0)
})
