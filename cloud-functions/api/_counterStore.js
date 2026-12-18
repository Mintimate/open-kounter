import { createPostgresCounters } from './_postgresCounters.js'
import { SQL_DATABASE } from './_postgresRpc.js'

export function createCounterStore(env) {
  const store = createPostgresCounters(env)
  return {
    ...store,
    async exportBackup({ allowedDomains, ignoredTargets }) {
      const { items, daily } = await store.snapshot()
      return { counters: items, daily, allowedDomains, ignoredTargets: ignoredTargets ?? [], timestamp: Date.now(), version: '3.0' }
    },
    async importBackup(counters, daily, { allowedDomains, ignoredTargets }, authStore) {
      const count = await store.replace(counters, daily, { allowedDomains, ignoredTargets })
      // The existing Makers RPCs store configuration separately.
      if (!env?.[SQL_DATABASE]) {
        if (allowedDomains !== undefined) await authStore.setAllowedDomains(allowedDomains)
        if (ignoredTargets !== undefined) await authStore.setIgnoredTargets(ignoredTargets)
      }
      return count
    }
  }
}
