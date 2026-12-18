import { createHash } from 'node:crypto'
import { validateCounterValue } from '../../cloud-functions/api/_counterValidation.js'

function hash(value) {
  if (typeof value !== 'string' || !value) throw new Error('Invalid identifier')
  return createHash('sha256').update(value).digest('hex')
}

async function config(query, op, p) {
  const [row] = await query('SELECT * FROM ok_config WHERE id = 1')
  if (op === 'get_state') {
    const [count] = await query('SELECT COUNT(*) AS total FROM ok_credentials')
    return {
      token: row.admin_token, allowedDomains: JSON.parse(row.allowed_domains),
      ignoredTargets: JSON.parse(row.ignored_targets), lastChallengeCleanup: JSON.parse(row.last_cleanup),
      initializedAt: Number(row.initialized_at), updatedAt: Number(row.updated_at),
      passkeyCount: Number(count.total), version: '3.0'
    }
  }
  if (op === 'set_allowed_domains' || op === 'set_ignored_targets') {
    const domains = op === 'set_allowed_domains'
    const value = domains ? p.allowedDomains : p.ignoredTargets
    const field = domains ? 'allowed_domains' : 'ignored_targets'
    await query(`UPDATE ok_config SET ${field} = ?, updated_at = ? WHERE id = 1`, [JSON.stringify(value), p.now])
    return value
  }
  if (!['init_token', 'sync_admin_token', 'update_token'].includes(op)) throw new Error('Invalid operation')
  const sync = op === 'init_token' && row.admin_token !== null
  if (sync && (!p.envAdminToken || row.admin_token === p.envAdminToken)) return { status: 'already_initialized' }
  const token = sync ? p.envAdminToken : op === 'update_token' ? p.newToken : p.token
  if (typeof token !== 'string' || !token) throw new Error('Invalid token')
  await query('UPDATE ok_config SET admin_token = ?, initialized_at = ?, updated_at = ? WHERE id = 1',
    [token, Number(row.initialized_at) || p.now, p.now])
  return op === 'init_token' ? { status: sync ? 'synced' : 'initialized' } : true
}

function credential(row) {
  return {
    id: row.credential_id, userId: row.user_id, webAuthnUserID: row.user_handle,
    label: row.label, deviceType: row.device_type, backedUp: Boolean(row.backed_up),
    transports: JSON.parse(row.transports), createdAt: Number(row.created_at),
    lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at)
  }
}

async function register(query, p, user) {
  const c = p.credential
  const digest = hash(c.id)
  if (user && user.user_id !== p.userId) throw new Error('User mismatch')
  if (!user) await query('INSERT INTO ok_users (user_id, username, name_hash) VALUES (?,?,?)',
    [p.userId, p.username, hash(p.username)])
  const [prior] = await query('SELECT * FROM ok_credentials WHERE credential_hash = ?', [digest])
  if (prior && (prior.user_id !== p.userId || prior.credential_id !== c.id)) throw new Error('Credential mismatch')
  const [count] = await query('SELECT COUNT(*) AS total FROM ok_credentials WHERE user_id = ?', [p.userId])
  if (!prior && Number(count.total) >= 20) throw new Error('Passkey limit reached')
  const label = c.label?.trim() || prior?.label || 'Passkey ' + (Number(count.total) + 1)
  if (label.length > 64 || !c.publicKey || !c.webAuthnUserID) throw new Error('Invalid credential')
  const params = [label, c.webAuthnUserID, c.publicKey, c.publicKeyFormat || 'cose',
    validateCounterValue(c.counter), JSON.stringify(c.transports || []), c.deviceType || 'singleDevice', Number(!!c.backedUp)]
  if (prior) {
    await query(`UPDATE ok_credentials SET label = ?, user_handle = ?, public_key = ?, key_format = ?,
      sign_count = ?, transports = ?, device_type = ?, backed_up = ? WHERE credential_hash = ?`, [...params, digest])
  } else {
    await query(`INSERT INTO ok_credentials (label, user_handle, public_key, key_format, sign_count,
      transports, device_type, backed_up, credential_hash, credential_id, user_id, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [...params, digest, c.id, p.userId, p.now])
  }
  return { credentialId: c.id, label }
}

async function passkeys(query, op, p) {
  if (op === 'passkey_get_credential') {
    const [row] = await query(`SELECT c.*, u.username FROM ok_credentials c JOIN ok_users u ON c.user_id = u.user_id
      WHERE c.credential_hash = ?`, [hash(p.credentialId)])
    if (!row || row.credential_id !== p.credentialId) return null
    return { ...credential(row), username: row.username, publicKey: row.public_key,
      publicKeyFormat: row.key_format, counter: Number(row.sign_count) }
  }
  if (op === 'passkey_commit_counter') {
    const count = validateCounterValue(p.newCounter)
    const changed = await query(`UPDATE ok_credentials SET sign_count = ?, public_key = ?, key_format = ?,
      device_type = COALESCE(?, device_type), backed_up = COALESCE(?, backed_up), last_used_at = ?
      WHERE credential_hash = ? AND user_id = ? AND (sign_count < ? OR (sign_count = 0 AND ? = 0))`,
    [count, p.publicKey, p.publicKeyFormat || 'cose', p.deviceType || null,
      p.backedUp == null ? null : Number(p.backedUp), p.now, hash(p.credentialId), p.userId, count, count])
    return changed === 1
  }

  const [user] = await query('SELECT * FROM ok_users WHERE name_hash = ?', [hash(p.username)])
  if (user && user.username !== p.username) throw new Error('Username mismatch')
  if (op === 'passkey_register') return register(query, p, user)
  if (op === 'passkey_status' || op === 'passkey_list') {
    const rows = user ? await query('SELECT * FROM ok_credentials WHERE user_id = ? ORDER BY created_at, credential_id', [user.user_id]) : []
    if (op === 'passkey_status') return { count: rows.length, enabled: rows.length > 0 }
    return { userId: user?.user_id ?? null, credentials: rows.map(credential) }
  }
  if (!user) return false
  const params = [user.user_id, hash(p.credentialId)]
  if (op === 'passkey_delete') {
    return (await query('DELETE FROM ok_credentials WHERE user_id = ? AND credential_hash = ?', params)) === 1
  }
  if (op === 'passkey_rename' && p.label?.trim() && p.label.trim().length <= 64) {
    return (await query('UPDATE ok_credentials SET label = ? WHERE user_id = ? AND credential_hash = ?',
      [p.label.trim(), ...params])) === 1
  }
  throw new Error('Invalid operation')
}

async function ephemeral(query, op, p) {
  if (typeof p.id !== 'string' || !p.id || p.id.length > 128) throw new Error('Invalid token ID')
  const params = [p.kind, p.id]
  if (op === 'ephemeral_put') {
    await query('INSERT INTO ok_tokens (kind, token_id, payload, expires_at) VALUES (?,?,?,?)',
      [...params, JSON.stringify(p.data), p.expiresAt])
    return true
  }
  const where = 'kind = ? AND token_id = ? AND consumed_at IS NULL'
  if (op === 'ephemeral_cancel') {
    await query('DELETE FROM ok_tokens WHERE ' + where, params)
    return true
  }
  if (op !== 'ephemeral_get' && op !== 'ephemeral_consume') throw new Error('Invalid operation')
  const consume = op === 'ephemeral_consume'
  const [row] = await query(`SELECT payload FROM ok_tokens WHERE ${where} AND expires_at > ?${consume ? ' FOR UPDATE' : ''}`,
    [...params, p.now])
  if (!row) return null
  if (consume) await query('UPDATE ok_tokens SET consumed_at = ?, payload = NULL WHERE ' + where, [p.now, ...params])
  return JSON.parse(row.payload)
}

async function cleanup(query, p) {
  const rows = await query(`SELECT token_id, expires_at FROM ok_tokens
    WHERE kind = 'passkey_challenge' AND consumed_at IS NULL ORDER BY expires_at, token_id LIMIT 101 FOR UPDATE`)
  const scanned = Math.min(rows.length, 100)
  const expired = rows.filter(row => Number(row.expires_at) <= p.expiredBefore)
  const ids = expired.slice(0, 100).map(row => row.token_id)
  if (ids.length) await query(`DELETE FROM ok_tokens WHERE kind = 'passkey_challenge'
    AND consumed_at IS NULL AND token_id IN (${ids.map(() => '?').join(',')})`, ids)
  const result = { scanned, deleted: ids.length, skipped: scanned - ids.length, failed: 0, hasMore: expired.length > 100 }
  await query('UPDATE ok_config SET last_cleanup = ? WHERE id = 1',
    [JSON.stringify({ ...result, at: p.now, source: p.source })])
  return result
}

export async function auth(query, op, payload) {
  if (op.startsWith('passkey_')) return passkeys(query, op, payload)
  if (op.startsWith('ephemeral_')) return ephemeral(query, op, payload)
  if (op === 'cleanup_challenges') return cleanup(query, payload)
  return config(query, op, payload)
}
