import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { exportMakers } from '../scripts/export-makers.mjs'

test('Makers export reads only trusted endpoints, omits credentials and never overwrites a backup', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ok-backup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'backup.json')
  const env = { MY_PG_URL: 'https://makers-test.ap-guangzhou.pg.edgeone.site', MY_PG_SECRET_KEY: randomUUID() }
  const token = randomUUID()
  const ops = []
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    const { op } = JSON.parse(request.body)
    ops.push(op)
    if (op === 'get_state') return Response.json({
      token, initializedAt: 1, updatedAt: 1, allowedDomains: ['example.com'], ignoredTargets: ['/draft']
    })
    assert.equal(op, 'snapshot')
    return Response.json({ records: [{
      key: Buffer.from('__proto__', 'utf16le').toString('hex'), time: 42, created_at: 1, updated_at: 2
    }], daily: {} })
  })
  await assert.rejects(exportMakers({ ...env, MY_PG_URL: 'https://other.example' }, file))
  assert.deepEqual(ops, [])
  assert.equal(await exportMakers(env, file), 1)
  assert.deepEqual(ops, ['get_state', 'snapshot'])
  const bytes = await readFile(file, 'utf8')
  assert.ok(!bytes.includes(token) && !bytes.includes(env.MY_PG_SECRET_KEY))
  assert.equal(JSON.parse(bytes).counters.__proto__.time, 42)
  assert.deepEqual(JSON.parse(bytes).ignoredTargets, ['/draft'])
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
  await assert.rejects(exportMakers(env, file), { code: 'EEXIST' })
})
