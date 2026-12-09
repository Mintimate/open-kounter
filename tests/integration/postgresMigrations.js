import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { buildMakersManifest } from '../../scripts/build-makers-manifest.mjs'
import { readAppliedPostgresMigrations } from '../../scripts/postgres-migration-history.mjs'

const sqlDir = new URL('../../db/migrations/', import.meta.url)

export async function createMigrationInstaller(t, pool) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'open-kounter-install-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const migrations = '.edgeone/postgres'
  await cp(sqlDir, path.join(cwd, 'db/migrations'), { recursive: true })
  await mkdir(path.join(cwd, 'dist'))
  await writeFile(path.join(cwd, 'dist/index.html'), '<!DOCTYPE html>')
  await writeFile(path.join(cwd, 'edgeone.json'), JSON.stringify({ outputDirectory: 'dist', integrations: { postgres: { migrations } } }))
  const names = (await readdir(sqlDir)).filter(name => name.endsWith('.sql')).sort()
  const env = {
    OPEN_KOUNTER_STORAGE: 'postgresql',
    MY_PG_URL: 'https://makers-1234abcd.ap-guangzhou.pg.edgeone.site/rest/v1',
    MY_PG_SECRET_KEY: randomUUID()
  }

  // Simulate only PostgREST's HTTP transport. Role, permissions, missing-table
  // errors, stored receipts and DDL transactions are all real PostgreSQL behavior.
  const fetchHistory = async (url, init) => {
    const request = new Request(url, init)
    assert.equal(request.method, 'GET')
    assert.equal(new URL(request.url).pathname, '/rest/v1/open_kounter_schema_migrations')
    const client = await pool.connect()
    try {
      await client.query('BEGIN READ ONLY')
      await client.query('SET LOCAL ROLE service_role')
      const { rows } = await client.query('SELECT name, sha256 FROM public.open_kounter_schema_migrations ORDER BY name')
      await client.query('COMMIT')
      const range = rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0'
      return Response.json(rows, { headers: { 'Content-Range': range } })
    } catch (error) {
      await client.query('ROLLBACK')
      return Response.json({ code: error.code, message: error.message }, { status: error.code === '42P01' ? 404 : 403 })
    } finally {
      client.release()
    }
  }

  async function install() {
    const appliedMigrations = await readAppliedPostgresMigrations(env, fetchHistory)
    const build = buildMakersManifest({ cwd, env, appliedMigrations, log: () => {} })
    const directory = path.join(cwd, migrations)
    const pending = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()
    assert.equal(pending.length, build.migrationCount)
    for (const filename of pending) {
      // A file is submitted as one query so its DDL and its receipt commit together.
      await pool.query(await readFile(path.join(directory, filename), 'utf8'))
    }
    return pending
  }
  return { install, names }
}
