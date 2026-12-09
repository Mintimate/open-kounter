import {
  createAuthStore,
  jsonResponse,
  optionsResponse,
  RES_CODE,
  requireAuth
} from './_api.js'
import { importLegacyBundle, migrateFromLegacy } from './_legacyMigration.js'

export async function onRequest(context) {
  const { request, env } = context

  if (request.method === 'OPTIONS') {
    return optionsResponse(request)
  }

  try {
    const authStore = createAuthStore(context)
    if (request.method !== 'POST') {
      throw new Error('Method not allowed')
    }

    const body = await request.json()
    const { token, action, legacyToken, legacyBundle } = body
    const state = await authStore.getState()
    const isInitialized = !!(state.token || env.ADMIN_TOKEN)

    if (action === 'migrate_from_legacy') {
      if (isInitialized) {
        await requireAuth(request, authStore, env)
      }

      const migrationToken = legacyToken || token
      if (!migrationToken) {
        throw new Error('Missing token')
      }

      const migrationOptions = { requireUninitialized: !isInitialized }
      const result = legacyBundle
        ? await importLegacyBundle(authStore, env, legacyBundle, migrationOptions)
        : await migrateFromLegacy(request, env, authStore, migrationToken, migrationOptions)
      return jsonResponse(request, {
        code: RES_CODE.SUCCESS,
        data: result
      })
    }

    const initToken = env.ADMIN_TOKEN || token
    if (!initToken) {
      throw new Error('Missing token')
    }

    if (state.token && (!env.ADMIN_TOKEN || state.token === env.ADMIN_TOKEN)) {
      return jsonResponse(request, {
        code: RES_CODE.FAIL,
        message: 'Already initialized'
      })
    }

    const result = await authStore.initToken({
      token: initToken,
      envAdminToken: env.ADMIN_TOKEN || null
    })
    if (result.status === 'already_initialized') {
      return jsonResponse(request, {
        code: RES_CODE.FAIL,
        message: 'Already initialized'
      })
    }

    return jsonResponse(request, {
      code: RES_CODE.SUCCESS,
      data: { message: result.status === 'synced' ? 'Token synced with ADMIN_TOKEN' : 'Initialized successfully' }
    })
  } catch (error) {
    return jsonResponse(request, {
      code: RES_CODE.FAIL,
      message: error.message
    })
  }
}

export default { onRequest }
