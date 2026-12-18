import { readFile } from 'node:fs/promises'
import { initialize } from './schema.js'
import { counters } from './counters.js'
import { auth } from './auth.js'

const readOps = new Set(['get', 'snapshot', 'get_state', 'passkey_status', 'passkey_list',
  'passkey_get_credential', 'ephemeral_get'])

export async function connect(env) {
  const mysql = env.DB_TYPE === 'mysql'
  if (!mysql && env.DB_TYPE !== 'postgres') throw new Error('Invalid DB_TYPE')
  if (env.DB_PASSWORD_FILE && env.DB_PASSWORD) throw new Error('Conflicting database password sources')
  const password = env.DB_PASSWORD_FILE
    ? (await readFile(env.DB_PASSWORD_FILE, 'utf8')).replace(/\r?\n$/, '')
    : env.DB_PASSWORD
  if (!env.DB_HOST || !env.DB_USER || !password || !env.DB_NAME) throw new Error('Missing database settings')
  if (env.DB_TLS && !['true', 'false'].includes(env.DB_TLS)) throw new Error('Invalid DB_TLS')
  const config = {
    host: env.DB_HOST, user: env.DB_USER, password, database: env.DB_NAME,
    port: Number(env.DB_PORT || (mysql ? 3306 : 5432)),
    ssl: env.DB_TLS === 'true' ? { rejectUnauthorized: true } : undefined
  }
  const pool = mysql
    ? (await import('mysql2/promise')).createPool({
        ...config, connectionLimit: 10, queueLimit: 100, charset: 'utf8mb4',
        supportBigNumbers: true, bigNumberStrings: true
      })
    : new (await import('pg')).Pool({ ...config, max: 10, connectionTimeoutMillis: 10000 })
  if (!mysql) pool.on('error', () => console.error('Database connection lost'))

  async function session(work) {
    const client = mysql ? await pool.getConnection() : await pool.connect()
    let discard = false
    // SQL text comes only from this module and the application queries, never user input.
    async function query(sql, params = []) {
      if (mysql) {
        // MySQL does not support BEGIN in the prepared statement protocol.
        const [result] = params.length ? await client.execute(sql, params) : await client.query(sql)
        return Array.isArray(result) ? result : result.affectedRows
      }
      let index = 0
      const result = await client.query(sql.replaceAll('?', () => '$' + ++index), params)
      return result.command === 'SELECT' ? result.rows : result.rowCount
    }
    try {
      return await work(query)
    } catch (error) {
      try { await query('ROLLBACK') } catch { discard = true }
      throw error
    } finally {
      if (mysql && discard) client.destroy()
      else client.release(discard)
    }
  }

  try {
    await session(query => initialize(query, mysql))
  } catch (error) {
    await pool.end()
    throw error
  }

  async function rpc(name, op, payload = {}) {
    try {
      return await session(async query => {
        // Snapshots read counters and daily totals from the same MVCC snapshot.
        if (mysql) await query('SET TRANSACTION ISOLATION LEVEL ' + (op === 'snapshot' ? 'REPEATABLE READ' : 'READ COMMITTED'))
        await query(!mysql && op === 'snapshot' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN')
        // Serialize mutations across replicas, including replacement of an entire backup.
        // Ephemeral tokens have their own primary key and one-time row locks.
        if (!readOps.has(op) && !op.startsWith('ephemeral_')) {
          await query('SELECT id FROM ok_config WHERE id = 1 FOR UPDATE')
        }
        const handler = name === 'open_kounter_counters_v1' ? counters
          : name === 'open_kounter_auth_v1' ? auth : null
        if (!handler) throw new Error('Unknown database operation')
        const result = await handler(query, op, payload)
        await query('COMMIT')
        return result
      })
    } catch (error) {
      if (op === 'ephemeral_put' && ['ER_DUP_ENTRY', '23505'].includes(error.code)) return false
      // Never expose driver messages, SQL, parameters or connection strings to the API.
      // A failed commit may have succeeded on the server. Never replay a write.
      throw new Error('Database request failed')
    }
  }
  return {
    type: env.DB_TYPE,
    rpc,
    check: async () => { await rpc('open_kounter_auth_v1', 'get_state') },
    close: () => pool.end()
  }
}
