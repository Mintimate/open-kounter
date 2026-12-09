import { createHash, timingSafeEqual } from 'node:crypto'
import { createOpenKounterStore } from '../_blobStore.js'
import { failResponse, optionsResponse, requireAuth, successResponse } from '../_api.js'
import { createPostgresRpc, PG_SCHEMA_NOT_INITIALIZED } from '../_postgresRpc.js'
import { inspectMigrationDestination, inspectMigrationSource, runStorageMigration } from '../_storageMigration.js'

const digest = value => createHash('sha256').update(value).digest()

export async function onRequest({ request, env }) {
  if (request.method === 'OPTIONS') return optionsResponse(request)
  if (request.method !== 'POST') return failResponse(request, 'Method not allowed')
  const key = env.OPEN_KOUNTER_MIGRATION_KEY
  if (typeof key !== 'string' || key.length < 32 ||
      !timingSafeEqual(digest(request.headers.get('Authorization') || ''), digest('Bearer ' + key))) {
    return failResponse(request, 'Unauthorized')
  }
  try {
    const input = await request.json()
    if (input?.action === 'inspect') {
      const start = Date.now()
      const { component } = input
      let summary
      if (component === 'source') {
        summary = await inspectMigrationSource(createOpenKounterStore(env))
      } else if (component === 'destination') {
        summary = await inspectMigrationDestination(createPostgresRpc(env, 'open_kounter_migrate_v1'))
      } else {
        return failResponse(request, 'Unknown inspection component')
      }
      return successResponse(request, { component, ...summary, elapsedMs: Date.now() - start })
    }
    if (input?.action === 'apply' && env.OPEN_KOUNTER_STORAGE_MAINTENANCE !== '1') {
      return failResponse(request, 'Applying a migration requires storage maintenance mode')
    }
    const source = createOpenKounterStore(env)
    // This deployment-scoped maintenance credential is valid only on this route.
    await requireAuth(request, source, { ADMIN_TOKEN: key })
    const rpc = createPostgresRpc(env, 'open_kounter_migrate_v1')
    const result = await runStorageMigration(source, rpc, input)
    return successResponse(request, result)
  } catch (error) {
    // Blob/DB errors may contain storage paths or credential material.
    const known = [
      'Source listing failed',
      'Source has an active or orphaned lock',
      'Source is missing its system state',
      'Source changed during migration',
      'Source changed since plan',
      'Destination differs from source',
      'Missing destination fingerprint',
      'Invalid destination summary',
      'Source contains an invalid JSON document',
      'Source contains an invalid Passkey user',
      'Source contains an invalid Passkey credential',
      'Source contains an orphaned Passkey credential',
      'Source contains an invalid transient document',
      'Source contains an invalid consumed receipt',
      'Source contains an unsupported document key',
      'Unknown migration action',
      'PostgreSQL configuration is incomplete',
      PG_SCHEMA_NOT_INITIALIZED
    ]
    return failResponse(request, known.includes(error?.message) ? error.message : 'Storage migration failed')
  }
}
