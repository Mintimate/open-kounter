import { fileURLToPath } from 'node:url'
import { postgresSetupHint } from '../src/utils/postgresSetupHint.js'

const TARGET = '__open_kounter_probe__'
const probes = {
  home: {
    path: '/',
    valid: html => html.includes('<title>Open Kounter Admin</title>') && html.includes('id="app"')
  },
  auth: {
    path: '/api/auth',
    statusQuery: true,
    valid: data => data?.initialized === true && data.hasAdminToken === true
  },
  passkey: {
    path: '/api/passkey',
    statusQuery: true,
    valid: data => data?.enabled === false && data.count === 0
  },
  counter: {
    path: '/api/counter',
    valid: data => data?.target === TARGET && data.time === 0
  }
}

// Fresh installs only. Keep the Makers access query on the same origin and
// never include URLs, response bodies or upstream error text in the report.
async function check(base, { path, statusQuery, valid }, fetchImpl) {
  const url = new URL(base)
  url.pathname = path
  if (path === '/api/counter') url.search += (url.search ? '&' : '?') + 'target=' + TARGET

  try {
    const response = await fetchImpl(url.href, {
      method: statusQuery ? 'POST' : 'GET',
      ...(statusQuery && {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'get_status' })
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000)
    })
    if (response.status !== 200) return { ok: false, error: 'http', status: response.status }
    const home = path === '/'
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (type !== (home ? 'text/html' : 'application/json')) {
      return { ok: false, error: 'content_type' }
    }
    const body = home ? await response.text() : await response.json()
    if (!home && body?.code !== 0) {
      const hint = postgresSetupHint(body?.message)
      return { ok: false, error: 'api', ...(hint && { hint }) }
    }
    return valid(home ? body : body.data) ? { ok: true } : { ok: false, error: 'unexpected_state' }
  } catch (error) {
    return { ok: false, error: error?.name === 'TimeoutError' ? 'timeout' : 'request_failed' }
  }
}

export async function verifyMakersDeployment(rawUrl, fetchImpl = fetch) {
  const base = URL.parse(rawUrl)
  if (!base || base.protocol !== 'https:' || base.username || base.password ||
      base.pathname !== '/' || base.hash || base.searchParams.has('target')) {
    throw new Error('请提供不含账号、密码、路径或片段的 HTTPS 根地址。')
  }
  const entries = await Promise.all(Object.entries(probes).map(async ([name, probe]) =>
    [name, await check(base, probe, fetchImpl)]
  ))
  return { ok: entries.every(([, result]) => result.ok), checks: Object.fromEntries(entries) }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const [, , url, ...extra] = process.argv
  if (extra.length || url?.includes('?')) {
    console.error('仅传入公开 HTTPS 根地址。含签名的临时链接请通过环境变量 EDGEONE_DEPLOY_URL 注入。')
    process.exitCode = 1
  } else {
    try {
      const report = await verifyMakersDeployment(url ?? process.env.EDGEONE_DEPLOY_URL)
      console.log(JSON.stringify(report))
      if (!report.ok) process.exitCode = 1
    } catch (error) {
      console.error(error.message)
      process.exitCode = 1
    }
  }
}
