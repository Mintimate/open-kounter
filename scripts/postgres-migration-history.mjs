import { storageMode } from '../cloud-functions/api/_postgresRpc.js'

const LEDGER = 'open_kounter_schema_migrations'
const MAKERS_DATABASE_HOST = /^makers-[a-z0-9]+(?:-[a-z0-9]+)*\.(?:ap-guangzhou|ap-singapore)\.pg\.edgeone\.site$/
export const MIGRATION_NAME = /^\d{3}-[a-z0-9]+(?:-[a-z0-9]+)*\.sql$/

function historyUrl(raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Invalid Makers PostgreSQL Data API URL')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
      || !MAKERS_DATABASE_HOST.test(url.hostname) || !/^\/(?:rest\/v1\/?)?$/.test(url.pathname)) {
    throw new Error('Invalid Makers PostgreSQL Data API URL')
  }
  url.pathname = '/rest/v1/' + LEDGER
  url.search = '?select=name,sha256&order=name.asc&limit=200'
  return url
}

function isMissingLedger(error) {
  if (typeof error?.message !== 'string') return false
  if (error.code === 'PGRST205') {
    return error.message.startsWith("Could not find the table 'public." + LEDGER + "' in the schema cache")
  }
  return error.code === '42P01' && [
    'relation "public.' + LEDGER + '" does not exist',
    'relation "' + LEDGER + '" does not exist'
  ].includes(error.message)
}

async function readHistoryPage(url, key, fetchImpl, firstPage) {
  let response
  try {
    response = await fetchImpl(url.href, {
      method: 'GET',
      headers: {
        apikey: key, Authorization: 'Bearer ' + key, Accept: 'application/json',
        Prefer: 'count=exact'
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000)
    })
  } catch {
    throw new Error('Could not read the PostgreSQL migration history')
  }
  const http = ' (HTTP ' + response.status + ')'
  if (!response.ok && response.status !== 404) throw new Error('PostgreSQL migration history request failed' + http)
  if (/^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('Content-Type') || '')) {
    throw new Error('PostgreSQL migration history returned HTML' + http)
  }
  let body
  try {
    body = await response.json()
  } catch {
    throw new Error('PostgreSQL migration history returned invalid JSON' + http)
  }
  if (!response.ok) {
    if (firstPage && isMissingLedger(body)) return { rows: [], count: 0 }
    throw new Error('PostgreSQL migration history request failed' + http)
  }
  if (!Array.isArray(body)) {
    throw new Error('Invalid PostgreSQL migration history response')
  }
  const range = response.headers.get('Content-Range')?.split('/')
  const pageRange = body.length ? '0-' + (body.length - 1) : '*'
  const count = range?.length === 2 && range[0] === pageRange && /^\d+$/.test(range[1])
    ? Number(range[1]) : null
  return { rows: body, count }
}

export async function readAppliedPostgresMigrations(env, fetchImpl = fetch) {
  if (storageMode(env) !== 'postgresql') return []
  const { MY_PG_URL: endpoint, MY_PG_SECRET_KEY: key } = env
  if (!endpoint && !key) return [] // Unbound, offline build for a new database.
  if (!endpoint || typeof key !== 'string' || !key || /\s/.test(key)) {
    throw new Error('Incomplete PostgreSQL migration history binding')
  }
  const url = historyUrl(endpoint)
  const history = []
  let lastName = ''
  let total = null
  while (true) {
    const { rows, count } = await readHistoryPage(url, key, fetchImpl, !history.length)
    if (count !== null) {
      const currentTotal = history.length + count
      if (count < rows.length || currentTotal > 1000 || (total !== null && total !== currentTotal)) {
        throw new Error('Inconsistent PostgreSQL migration history count')
      }
      total = currentTotal
    }
    for (const row of rows) {
      if (!row || typeof row.name !== 'string' || !MIGRATION_NAME.test(row.name) || row.name <= lastName
          || typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256) || history.length >= 1000) {
        throw new Error('Invalid PostgreSQL migration history response')
      }
      history.push(row)
      lastName = row.name
    }
    if (total !== null && (history.length > total || (!rows.length && history.length !== total))) {
      throw new Error('Incomplete PostgreSQL migration history response')
    }
    // Servers can cap a page below the requested size. With no exact count,
    // continue by the final filename until an empty page confirms completion.
    if (!rows.length || history.length === total) return history
    url.searchParams.set('name', 'gt.' + lastName)
  }
}
