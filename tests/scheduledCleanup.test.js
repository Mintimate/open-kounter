import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, mock, test } from 'node:test'

import { createScheduledCleanupToken, validateScheduledCleanupToken } from '../cloud-functions/api/_scheduledCleanupAuth.js'
import { onRequest as counter } from '../cloud-functions/api/counter.js'
import { onRequest } from '../cloud-functions/api/maintenance/challenges.js'

const origin = 'https://scheduled-cleanup.example'
let rpcCalls, logs, env, cleanupResponse, failCleanup

beforeEach(() => {
  env = {
    ADMIN_TOKEN: randomUUID(),
    OPEN_KOUNTER_CLEANUP_SECRET: randomBytes(32).toString('base64url'),
    MY_PG_URL: 'https://db.example',
    MY_PG_SECRET_KEY: randomUUID()
  }
  rpcCalls = []
  logs = []
  cleanupResponse = { scanned: 100, deleted: 100, skipped: 0, failed: 0, hasMore: true }
  failCleanup = false
  mock.method(console, 'info', (message) => logs.push(message))
  mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body)
    rpcCalls.push({ url, ...body })
    if (body.op === 'get_state') {
      return Response.json({ token: env.ADMIN_TOKEN, allowedDomains: [], initializedAt: 1, updatedAt: 1, version: '3.0', passkeyCount: 0 })
    }
    if (body.op === 'cleanup_challenges') {
      if (failCleanup) return new Response('db down', { status: 500 })
      return Response.json(cleanupResponse)
    }
    throw new Error(`Unexpected RPC: ${body.op}`)
  })
})

afterEach(() => {
  mock.restoreAll()
})

const token = () => createScheduledCleanupToken(env.OPEN_KOUNTER_CLEANUP_SECRET)
const call = async ({ body, headers = {}, query = '', handler = onRequest } = {}) => {
  const request = new Request(`${origin}/api/maintenance/challenges${query}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? JSON.stringify({ cleanupToken: token() }) : body
  })
  return (await handler({ request, env })).json()
}

test('scheduled credentials are stable, purpose scoped HMACs and reject invalid secrets and token formats', () => {
  const secret = env.OPEN_KOUNTER_CLEANUP_SECRET
  const expected = createHmac('sha256', secret).update('open-kounter:maintenance:passkey-challenges:v1').digest('base64url')
  assert.equal(createScheduledCleanupToken(secret), expected)
  assert.match(expected, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(validateScheduledCleanupToken(expected, env), true)
  assert.equal(validateScheduledCleanupToken(expected, { OPEN_KOUNTER_CLEANUP_SECRET: randomBytes(32).toString('base64url') }), false)
  for (const invalidSecret of [undefined, null, 42, '', randomBytes(15).toString('hex')]) {
    assert.equal(createScheduledCleanupToken(invalidSecret), null)
    assert.equal(validateScheduledCleanupToken(expected, { OPEN_KOUNTER_CLEANUP_SECRET: invalidSecret }), false)
  }
  for (const invalidToken of [undefined, null, 42, [], {}, '', expected.slice(1), `${expected}=`, `${expected}\n`, expected.replace(/^./, '+')]) {
    assert.equal(validateScheduledCleanupToken(invalidToken, env), false)
  }
})

test('a scheduled invocation runs one bounded batch and logs only structured cleanup statistics', async () => {
  const proof = token()
  const result = await call()
  assert.deepEqual(result, { code: 0, data: { scanned: 100, deleted: 100, skipped: 0, failed: 0, hasMore: true } })
  assert.equal(rpcCalls.length, 1)
  assert.equal(rpcCalls[0].op, 'cleanup_challenges')
  assert.equal(rpcCalls[0].payload.limit, 100)
  assert.deepEqual(JSON.parse(logs[0]), { event: 'passkey_challenge_cleanup', ...result.data })
  const output = JSON.stringify({ result, logs })
  for (const secret of [proof, env.OPEN_KOUNTER_CLEANUP_SECRET, env.ADMIN_TOKEN, env.MY_PG_SECRET_KEY]) {
    assert.equal(output.includes(secret), false)
  }
})

test('malformed JSON, fields, oversized byte payloads and spoofed query/headers cause no RPC calls', async () => {
  const proof = token()
  const invalidRequests = [
    { body: '{' }, { body: '' }, { body: 'null' }, { body: '[]' }, { body: '{}' },
    { body: JSON.stringify({ cleanupToken: 42 }) },
    { body: JSON.stringify({ cleanupToken: [proof] }) },
    { body: JSON.stringify({ token: proof }) },
    { body: JSON.stringify({ cleanupToken: createScheduledCleanupToken(randomBytes(32).toString('base64url')) }) },
    { body: JSON.stringify({ cleanupToken: proof, padding: 'x'.repeat(1024) }), headers: { 'Content-Length': '1' } },
    { body: JSON.stringify({ cleanupToken: proof, padding: '汉'.repeat(340) }) },
    { body: '{}', query: `?cleanupToken=${encodeURIComponent(proof)}` },
    { body: '{}', headers: { 'X-Cleanup-Token': proof, 'X-EdgeOne-Schedule': 'true' } }
  ]
  for (const request of invalidRequests) assert.deepEqual(await call(request), { code: 1000, message: 'Unauthorized' })
  assert.deepEqual(rpcCalls, [])
  assert.deepEqual(logs, [])
})

test('streamed payloads are limited by actual bytes and stop reading when they exceed the limit', async () => {
  let canceled = false
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(700))
      controller.enqueue(new Uint8Array(700))
    },
    cancel() { canceled = true }
  })
  const request = new Request(`${origin}/api/maintenance/challenges`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body, duplex: 'half'
  })
  assert.deepEqual(await (await onRequest({ request, env })).json(), { code: 1000, message: 'Unauthorized' })
  assert.equal(canceled, true)
  assert.deepEqual(rpcCalls, [])
})

test('Makers shadowed Request.body property still authenticates via native stream prototype getter', async () => {
  const raw = JSON.stringify({ cleanupToken: token() })
  const request = new Request(`${origin}/api/maintenance/challenges`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw
  })
  Object.defineProperty(request, 'body', { value: { cleanupToken: token() }, configurable: true })
  const result = await (await onRequest({ request, env })).json()
  assert.equal(result.code, 0)
  assert.equal(rpcCalls.length, 1)
})

test('cleanupToken is rejected by normal admin APIs and admin bearer auth still triggers manual cleanup without schedule log', async () => {
  const proof = token()
  const adminReject = await call({
    handler: counter,
    headers: { Authorization: `Bearer ${proof}` },
    body: JSON.stringify({ action: 'list' })
  })
  assert.equal(adminReject.code, 1000)

  cleanupResponse = { scanned: 2, deleted: 1, skipped: 1, failed: 0, hasMore: false }
  const manual = await call({
    headers: { Authorization: `Bearer ${env.ADMIN_TOKEN}` },
    body: JSON.stringify({})
  })
  assert.deepEqual(manual, { code: 0, data: cleanupResponse })
  assert.deepEqual(logs, [])
})

test('scheduled cleanup failure logs sanitized error summary and hides internal details', async () => {
  failCleanup = true
  const result = await call()
  assert.deepEqual(result, { code: 1000, message: 'Challenge cleanup failed' })
  assert.deepEqual(JSON.parse(logs[0]), { event: 'passkey_challenge_cleanup', failed: 1, hasMore: true, status: 'error' })
})
