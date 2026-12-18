import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

import { onRequest as auth } from '../cloud-functions/api/auth.js'
import { onRequest as badge } from '../cloud-functions/api/badge.js'
import { onRequest as counter } from '../cloud-functions/api/counter.js'
import { onRequest as init } from '../cloud-functions/api/init.js'
import { onRequest as passkey } from '../cloud-functions/api/passkey.js'
import { onRequest as cleanup } from '../cloud-functions/api/maintenance/challenges.js'
import { SQL_DATABASE } from '../cloud-functions/api/_postgresRpc.js'
import { createScheduledCleanupToken } from '../cloud-functions/api/_scheduledCleanupAuth.js'

const routes = new Map([
  ['/api/auth', auth], ['/api/badge', badge], ['/api/counter', counter],
  ['/api/init', init], ['/api/passkey', passkey], ['/api/maintenance/challenges', cleanup]
])
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.woff2': 'font/woff2' }

function end(res, code) {
  res.writeHead(code, { 'Cache-Control': 'no-store' })
  res.end()
}

async function asset(res, path) {
  const file = path === '/' || path === '/404' ? '/index.html' : path
  if (!/^\/(?:assets\/[a-zA-Z0-9_.-]+|favicon\.(?:svg|png|ico)|index\.html)$/.test(file)) return end(res, 404)
  const mime = types[extname(file)]
  if (!mime) return end(res, 404)
  const bytes = await readFile(new URL('../dist' + file, import.meta.url))
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': file.startsWith('/assets/') ? 'public,max-age=31536000,immutable' : 'no-cache' })
  res.end(bytes)
}

async function handle(req, res, env) {
  // Never derive the WebAuthn origin from Host or proxy headers.
  if (!req.url.startsWith('/')) return end(res, 400)
  const url = new URL(env.PASSKEY_ORIGIN + req.url)
  if (url.pathname === '/healthz') {
    try {
      await env[SQL_DATABASE].check()
      return end(res, 200)
    } catch { return end(res, 503) }
  }
  const handler = routes.get(url.pathname)
  if (!handler) {
    if (!['GET', 'HEAD'].includes(req.method)) return end(res, 405)
    return asset(res, url.pathname)
  }
  if (!['POST', 'OPTIONS', 'GET'].includes(req.method)) return end(res, 405)
  const limit = handler === cleanup ? 1024 : 16 * 1024 * 1024
  const chunks = []
  let size = 0
  if (Number(req.headers['content-length']) > limit) return end(res, 413)
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) return end(res, 413)
    chunks.push(chunk)
  }
  const request = new Request(url, {
    method: req.method, headers: req.headers,
    body: req.method === 'POST' ? Buffer.concat(chunks) : undefined
  })
  const response = await handler({ request, env })
  const bytes = Buffer.from(await response.arrayBuffer())
  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(bytes)
}

export function httpServer(env) {
  return createServer({ requestTimeout: 30000 }, (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    handle(req, res, env).catch(error => end(res, error.code === 'ENOENT' ? 404 : 500))
  })
}

// Match the existing 03:00 Asia/Shanghai schedule (19:00 UTC).
export function scheduleCleanup(env) {
  if (!env.OPEN_KOUNTER_CLEANUP_SECRET) return () => {}
  const cleanupToken = createScheduledCleanupToken(env.OPEN_KOUNTER_CLEANUP_SECRET)
  if (!cleanupToken) throw new Error('Invalid cleanup secret')
  const day = 86_400_000
  let timer
  function schedule() {
    const delay = (19 * 3600000 - Date.now() % day + day) % day || day
    timer = setTimeout(async () => {
      schedule()
      const request = new Request(env.PASSKEY_ORIGIN + '/api/maintenance/challenges', {
        method: 'POST', body: JSON.stringify({ cleanupToken })
      })
      try {
        const response = await cleanup({ request, env })
        if ((await response.json()).code !== 0) throw new Error()
      } catch { console.error('Scheduled cleanup failed') }
    }, delay)
  }
  schedule()
  return () => clearTimeout(timer)
}
