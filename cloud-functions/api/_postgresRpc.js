export const PG_SCHEMA_NOT_INITIALIZED = 'PostgreSQL schema is not initialized'

const MISSING_SCHEMA_CODES = new Set(['PGRST202', '42P01', '42883'])

export function storageMode(env) {
  const value = env?.OPEN_KOUNTER_STORAGE ?? ''
  if (typeof value === 'string') {
    const mode = value.trim().toLowerCase()
    if (!mode || mode === 'blob') return 'blob'
    if (mode === 'postgresql') return mode
  }
  throw new Error('Invalid OPEN_KOUNTER_STORAGE')
}

export function createPostgresRpc(env, functionName) {
  const secret = env?.MY_PG_SECRET_KEY
  if (!env?.MY_PG_URL || typeof secret !== 'string' || !secret.trim()) {
    throw new Error('PostgreSQL configuration is incomplete')
  }
  let url
  try {
    url = new URL(env.MY_PG_URL)
  } catch {
    throw new Error('Invalid PostgreSQL URL')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid PostgreSQL URL')
  }
  if (!/^open_kounter_[a-z0-9_]+_v1$/.test(functionName)) throw new Error('Invalid PostgreSQL function')
  const base = url.pathname.replace(/\/+$/, '').replace(/\/rest\/v1$/i, '')
  url.pathname = `${base}/rest/v1/rpc/${functionName}`

  return async (op, payload = {}) => {
    let response
    try {
      response = await fetch(url.href, {
        method: 'POST',
        headers: { apikey: secret, Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ op, payload }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000)
      })
    } catch {
      throw new Error('PostgreSQL request failed')
    }
    if (!response.ok) {
      let errorCode = null
      try {
        const body = await response.json()
        if (typeof body?.code === 'string') errorCode = body.code
      } catch {
        // Ignore unparseable upstream payloads; never reflect raw database error text.
      }
      if (response.status === 404 || MISSING_SCHEMA_CODES.has(errorCode)) {
        throw new Error(PG_SCHEMA_NOT_INITIALIZED)
      }
      throw new Error(`PostgreSQL request failed (HTTP ${response.status})`)
    }
    try {
      return await response.json()
    } catch {
      throw new Error('Invalid PostgreSQL response')
    }
  }
}
