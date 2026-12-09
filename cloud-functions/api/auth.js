import {
  consumeManagementToken,
  createAuthStore,
  jsonResponse,
  optionsResponse,
  RES_CODE
} from './_api.js'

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
    const { action, token, newToken, managementToken } = body
    if (newToken !== undefined && (typeof newToken !== 'string' || !newToken)) throw new Error('Invalid new token')

    const state = await authStore.getState()
    const effectiveToken = env.ADMIN_TOKEN || state.token || null

    if (action === 'get_status') {
      return jsonResponse(request, {
        code: RES_CODE.SUCCESS,
        data: {
          hasAdminToken: !!env.ADMIN_TOKEN,
          initialized: !!effectiveToken
        }
      })
    }

    if (!effectiveToken) {
      return jsonResponse(request, {
        code: RES_CODE.FAIL,
        message: 'Not initialized'
      })
    }

    if (action === 'syncAdminToken') {
      if (!env.ADMIN_TOKEN) {
        return jsonResponse(request, {
          code: RES_CODE.FAIL,
          message: 'ADMIN_TOKEN not configured'
        })
      }

      if (!token || token !== env.ADMIN_TOKEN) {
        return jsonResponse(request, {
          code: RES_CODE.FAIL,
          message: 'Invalid ADMIN_TOKEN'
        })
      }

      await authStore.syncAdminToken(env.ADMIN_TOKEN)

      return jsonResponse(request, {
        code: RES_CODE.SUCCESS,
        message: 'Admin token synced with ADMIN_TOKEN'
      })
    }

    let authorized = false

    if (token && token === effectiveToken) {
      authorized = true
    } else if (managementToken && newToken) {
      const managementData = await consumeManagementToken(authStore, managementToken)
      if (managementData) {
        authorized = true
      }
    }

    if (!authorized) {
      return jsonResponse(request, {
        code: RES_CODE.FAIL,
        message: 'Invalid token or unauthorized'
      })
    }

    if (newToken) {
      await authStore.updateToken(newToken)

      return jsonResponse(request, {
        code: RES_CODE.SUCCESS,
        message: 'Token updated'
      })
    }

    return jsonResponse(request, {
      code: RES_CODE.SUCCESS,
      data: {
        authorized: true,
        initialized: !!state.token || !!env.ADMIN_TOKEN,
        hasAdminToken: !!env.ADMIN_TOKEN
      }
    })
  } catch (error) {
    return jsonResponse(request, {
      code: RES_CODE.FAIL,
      message: error.message
    })
  }
}

export default { onRequest }
