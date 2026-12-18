import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createAuthStore } from '../cloud-functions/api/_authStore.js'
import { createCounterStore } from '../cloud-functions/api/_counterStore.js'
import { makersDatabaseUrl } from './postgres-migration-history.mjs'

// The source is always a Makers HTTPS Data API endpoint. No application writes.
export async function exportMakers(env, destination) {
  makersDatabaseUrl(env.MY_PG_URL)
  const state = await createAuthStore({ env }).getState()
  const backup = await createCounterStore(env).exportBackup(state)
  await writeFile(destination, JSON.stringify(backup), { mode: 0o600, flag: 'wx' })
  return Object.keys(backup.counters).length
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const count = await exportMakers(process.env, 'open-kounter-backup-' + Date.now() + '.json')
    console.info('已导出计数器数量', count)
  } catch {
    console.error('导出未完成，请检查 Makers 数据库地址、权限和本地文件写入权限。请勿导入未完成的文件。')
    process.exitCode = 1
  }
}
