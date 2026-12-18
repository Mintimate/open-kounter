import { createHash } from 'node:crypto'
import { formatStatsDayKey, validateCounterValue } from '../../cloud-functions/api/_counterValidation.js'

function digest(key) {
  return createHash('sha256').update(key, 'hex').digest('hex')
}

function record(row) {
  return { key: row.target_hex, time: Number(row.hits), created_at: Number(row.created_at), updated_at: Number(row.updated_at) }
}

function bucket(row) {
  return { sitePv: Number(row.site_pv), siteUv: Number(row.site_uv), pageViews: Number(row.page_views) }
}

// Chunk bulk imports to keep driver parameter counts and packet sizes bounded.
async function insert(query, table, columns, rows) {
  const tuple = '(' + columns.map(() => '?').join(',') + ')'
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100)
    await query(`INSERT INTO ${table} (${columns.join(',')}) VALUES ${chunk.map(() => tuple).join(',')}`, chunk.flat())
  }
}

async function save(query, records) {
  await insert(query, 'ok_counters', ['digest', 'target_hex', 'hits', 'created_at', 'updated_at'],
    records.map(row => [digest(row.key), row.key, row.time, row.created_at, row.updated_at]))
}

async function updateDaily(query, keys, now) {
  const day = formatStatsDayKey(now)
  const [row] = await query('SELECT * FROM ok_daily WHERE stats_day = ?', [day])
  const values = row ? bucket(row) : { sitePv: 0, siteUv: 0, pageViews: 0 }
  for (const key of keys) {
    const target = Buffer.from(key, 'hex').toString('utf16le')
    const field = target === 'site-pv' ? 'sitePv' : target === 'site-uv' ? 'siteUv' : 'pageViews'
    values[field] = validateCounterValue(values[field] + 1)
  }
  const params = [values.sitePv, values.siteUv, values.pageViews, day]
  if (row) {
    await query('UPDATE ok_daily SET site_pv = ?, site_uv = ?, page_views = ? WHERE stats_day = ?', params)
  } else {
    await query('INSERT INTO ok_daily (site_pv, site_uv, page_views, stats_day) VALUES (?,?,?,?)', params)
    const days = await query('SELECT stats_day FROM ok_daily ORDER BY stats_day DESC')
    if (days.length > 30) await query('DELETE FROM ok_daily WHERE stats_day < ?', [days[29].stats_day])
  }
}

async function restore(query, { onlyIfEmpty, records, daily, allowedDomains, ignoredTargets }) {
  if (onlyIfEmpty && ((await query('SELECT 1 FROM ok_counters LIMIT 1')).length ||
      (await query('SELECT 1 FROM ok_daily LIMIT 1')).length)) throw new Error('Nonempty database')
  await query('DELETE FROM ok_counters')
  await query('DELETE FROM ok_daily')
  await save(query, records)
  await insert(query, 'ok_daily', ['stats_day', 'site_pv', 'site_uv', 'page_views'],
    Object.entries(daily).map(([day, v]) => [day, v.sitePv, v.siteUv, v.pageViews]))
  if (allowedDomains !== undefined || ignoredTargets !== undefined) {
    await query(`UPDATE ok_config SET allowed_domains = COALESCE(?, allowed_domains),
      ignored_targets = COALESCE(?, ignored_targets), updated_at = ? WHERE id = 1`,
    [JSON.stringify(allowedDomains) ?? null, JSON.stringify(ignoredTargets) ?? null, Date.now()])
  }
  return records.length
}

export async function counters(query, op, payload) {
  if (op === 'replace') return restore(query, payload)
  if (op === 'snapshot') {
    const records = (await query('SELECT * FROM ok_counters')).map(record)
    const daily = (await query('SELECT * FROM ok_daily')).map(row => [row.stats_day, bucket(row)])
    return { records, daily: Object.fromEntries(daily) }
  }

  const { key, keys = [key], now } = payload
  const hashes = [...new Set(keys.map(digest))]
  const where = 'digest IN (' + hashes.map(() => '?').join(',') + ')'
  const rows = await query('SELECT * FROM ok_counters WHERE ' + where, hashes)
  const entries = new Map(rows.map(row => [row.target_hex, record(row)]))
  if (op === 'get') return entries.get(key) ?? null
  if (op === 'delete') {
    if (rows.some(row => !keys.includes(row.target_hex))) throw new Error('Digest collision')
    return query('DELETE FROM ok_counters WHERE ' + where, hashes)
  }
  if (op !== 'inc' && op !== 'set') throw new Error('Unknown operation')

  const existing = new Set(entries.keys())
  const results = keys.map(k => {
    const prior = entries.get(k)
    const time = op === 'inc' ? validateCounterValue((prior?.time ?? 0) + 1) : payload.value
    entries.set(k, { key: k, time, created_at: prior?.created_at || now, updated_at: now })
    return time
  })
  const fresh = []
  for (const item of entries.values()) {
    if (!existing.has(item.key)) fresh.push(item)
    else await query('UPDATE ok_counters SET hits = ?, created_at = ?, updated_at = ? WHERE digest = ?',
      [item.time, item.created_at, now, digest(item.key)])
  }
  await save(query, fresh)
  if (op === 'set') return entries.get(key)
  await updateDaily(query, keys, now)
  return results
}
