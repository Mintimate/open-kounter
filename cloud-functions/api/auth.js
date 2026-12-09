import {
  consumeManagementToken,
  createAuthStore,
  jsonResponse,
  optionsResponse,
  requireAuth,
  RES_CODE
} from './_api.js'
import { hasOidcConfig, hashOidcValue } from './_oidc.js'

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
    const { action, token, newToken, managementToken, oidcSession } = body
    if (newToken !== undefined && (typeof newToken !== 'string' || !newToken)) throw new Error('Invalid new token')

    if (action === 'get_storage_info') {
      const { state } = await requireAuth(request, authStore, env)
      const oidcConfigured = hasOidcConfig(env)
      const passkeyStatus = await authStore.getPasskeyStatus('admin')
      const activeOidcIdentities = oidcConfigured
        ? state.oidcIdentities.filter((item) => item.issuer === env.OIDC_ISSUER)
        : state.oidcIdentities

      return jsonResponse(request, {
        code: RES_CODE.SUCCESS,
        data: {
          storageMode: authStore.mode,
          hasAdminToken: !!env.ADMIN_TOKEN,
          oidcConfigured,
          oidcBoundCount: activeOidcIdentities.length,
          passkeyCount: passkeyStatus.count,
          allowedDomainCount: state.allowedDomains.length,
          initializedAt: state.initializedAt || 0,
          updatedAt: state.updatedAt || 0
        }
      })
    }

    const state = await authStore.getState()
    const effectiveToken = env.ADMIN_TOKEN || state.token || null
    const oidcConfigured = hasOidcConfig(env)

    if (action === 'get_status') {
      const oidcLoginEnabled = oidcConfigured
        && state.oidcIdentities.some((item) => item.issuer === env.OIDC_ISSUER && item.sub)

      return jsonResponse(request, {
        code: RES_CODE.SUCCESS,
        data: {
          hasAdminToken: !!env.ADMIN_TOKEN,
          initialized: !!effectiveToken,
          // OIDC 登录按钮仅在配置完整且已绑定当前 Issuer 身份时显示
          oidcLoginEnabled
        }
      })
    }

    if (!effectiveToken) {
      return jsonResponse(request, {
        code: RES_CODE.FAIL,
        message: 'Not initialized'
      })
    }

    // OIDC session 验证
    if (action === 'oidc_verify' && oidcSession) {
      const sessionData = await authStore.consumeEphemeral('oidc_session', oidcSession)
      const matchedIdentity = sessionData
        ? state.oidcIdentities.find((item) => item.issuer === env.OIDC_ISSUER && item.sub === sessionData.sub)
        : null
      if (!sessionData || sessionData.issuer !== env.OIDC_ISSUER
        || !matchedIdentity
        || sessionData.boundAt !== matchedIdentity.boundAt
        || sessionData.tokenHash !== hashOidcValue(effectiveToken)) {
        throw new Error('Invalid or expired OIDC session')
      }
      return jsonResponse(request, {
        code: RES_CODE.SUCCESS,
        data: { authorized: true, token: effectiveToken, storageMode: authStore.mode }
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
        storageMode: authStore.mode,
        hasAdminToken: !!env.ADMIN_TOKEN,
        oidcConfigured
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
