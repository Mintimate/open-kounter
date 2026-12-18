// Self-hosted tables are separate from the immutable Makers RPC migrations.
// All indexed opaque IDs are ASCII and case-sensitive. JSON is encoded by JS.
export async function initialize(query, mysql) {
  const text = mysql ? 'MEDIUMTEXT' : 'TEXT'
  const suffix = mysql ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin' : ''
  const tables = {
    config: `id INT PRIMARY KEY, schema_version INT NOT NULL, admin_token TEXT,
      allowed_domains ${text} NOT NULL, ignored_targets ${text} NOT NULL, last_cleanup TEXT,
      initialized_at BIGINT NOT NULL, updated_at BIGINT NOT NULL`,
    counters: `digest CHAR(64) PRIMARY KEY, target_hex TEXT NOT NULL,
      hits BIGINT NOT NULL CHECK (hits BETWEEN 0 AND 9007199254740991),
      created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL`,
    daily: `stats_day CHAR(10) PRIMARY KEY, site_pv BIGINT NOT NULL,
      site_uv BIGINT NOT NULL, page_views BIGINT NOT NULL`,
    users: `user_id VARCHAR(128) PRIMARY KEY, username TEXT NOT NULL,
      name_hash CHAR(64) NOT NULL UNIQUE`,
    credentials: `credential_hash CHAR(64) PRIMARY KEY, user_id VARCHAR(128) NOT NULL,
      credential_id TEXT NOT NULL, label VARCHAR(64) NOT NULL, public_key TEXT NOT NULL,
      key_format VARCHAR(32) NOT NULL, sign_count BIGINT NOT NULL, user_handle TEXT NOT NULL,
      transports TEXT NOT NULL, device_type VARCHAR(32) NOT NULL, backed_up INT NOT NULL,
      created_at BIGINT NOT NULL, last_used_at BIGINT,
      FOREIGN KEY (user_id) REFERENCES ok_users(user_id)`,
    tokens: `kind VARCHAR(32) NOT NULL, token_id VARCHAR(128) NOT NULL,
      payload ${text}, expires_at BIGINT NOT NULL, consumed_at BIGINT,
      PRIMARY KEY (kind, token_id)
      ${mysql ? ', INDEX ok_cleanup (kind, consumed_at, expires_at, token_id)' : ''}`
  }

  for (const [table, fields] of Object.entries(tables)) {
    await query(`CREATE TABLE IF NOT EXISTS ok_${table} (${fields})${suffix}`)
  }
  if (!mysql) await query('CREATE INDEX IF NOT EXISTS ok_cleanup ON ok_tokens (kind, consumed_at, expires_at, token_id)')
  const conflict = mysql ? 'ON DUPLICATE KEY UPDATE id = 1' : 'ON CONFLICT (id) DO NOTHING'
  await query(`INSERT INTO ok_config
    (id, schema_version, allowed_domains, ignored_targets, initialized_at, updated_at)
    VALUES (1, 1, '[]', '[]', 0, 0) ${conflict}`)
  const [config] = await query('SELECT schema_version FROM ok_config WHERE id = 1')
  if (config?.schema_version !== 1) throw new Error('Unsupported database schema')
}
