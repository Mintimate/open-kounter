import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildIntegrationSnippets,
  DEFAULT_BASE_URL,
  DEFAULT_SAMPLE_TARGET,
  normalizeBaseUrl,
  normalizeSampleTarget,
  TOKEN_PLACEHOLDER
} from '../src/utils/integrationSnippets.js'

test('normalizeBaseUrl strips trailing slashes and falls back on blank input', () => {
  assert.equal(normalizeBaseUrl(' https://kounter.example.com/// '), 'https://kounter.example.com')
  assert.equal(normalizeBaseUrl('   '), DEFAULT_BASE_URL)
  assert.equal(normalizeBaseUrl('///'), DEFAULT_BASE_URL)
})

test('normalizeSampleTarget trims input and falls back on blank input', () => {
  assert.equal(normalizeSampleTarget('  /docs/intro  '), '/docs/intro')
  assert.equal(normalizeSampleTarget(''), DEFAULT_SAMPLE_TARGET)
})

test('buildIntegrationSnippets generates valid cURL snippets with URL encoding and shell escaping', () => {
  const result = buildIntegrationSnippets({
    baseUrl: 'https://kounter.example.com/',
    target: "/posts/it's-ok/",
    format: 'curl'
  })

  assert.equal(result.baseUrl, 'https://kounter.example.com')
  assert.equal(result.counterUrl, 'https://kounter.example.com/api/counter')

  const getSnippet = result.publicEndpoints.find((item) => item.id === 'get-counter')
  assert.ok(getSnippet)
  assert.equal(getSnippet.method, 'GET')
  assert.match(getSnippet.code, /^curl -X GET /)
  assert.ok(getSnippet.code.includes(`%2Fposts%2Fit'\\''s-ok%2F`))

  const batchSnippet = result.publicEndpoints.find((item) => item.id === 'batch-inc')
  assert.ok(batchSnippet)
  assert.ok(batchSnippet.code.includes('"action": "batch_inc"'))
  assert.ok(batchSnippet.code.includes(`it'\\''s-ok`))

  const setSnippet = result.adminEndpoints.find((item) => item.id === 'set-counter')
  assert.ok(setSnippet)
  assert.ok(setSnippet.code.includes(`Authorization: Bearer ${TOKEN_PLACEHOLDER}`))
  assert.ok(setSnippet.code.includes('"action": "set"'))

  assert.ok(result.skillPrompt.includes('https://kounter.example.com'))
})

test('buildIntegrationSnippets switches to fetch format and avoids duplicate site-pv in batch_inc', () => {
  const result = buildIntegrationSnippets({
    baseUrl: 'https://kounter.example.com',
    target: 'site-pv',
    format: 'fetch'
  })

  const getSnippet = result.publicEndpoints.find((item) => item.id === 'get-counter')
  assert.ok(getSnippet.code.includes('await fetch("https://kounter.example.com/api/counter?target=site-pv")'))

  const batchSnippet = result.publicEndpoints.find((item) => item.id === 'batch-inc')
  assert.ok(batchSnippet.code.includes('"target": "site-pv"'))
  assert.ok(batchSnippet.code.includes('"target": "site-uv"'))

  for (const endpoint of result.adminEndpoints) {
    assert.ok(endpoint.code.includes(`"Authorization": "Bearer ${TOKEN_PLACEHOLDER}"`))
  }
})
