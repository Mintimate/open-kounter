import {
  createAuthStore,
  jsonResponse,
  optionsResponse,
  requireAuth,
  RES_CODE
} from '../_api.js'
import { hasOidcConfig } from '../_oidc.js'

/**
 * OIDC 状态查询与身份管理
 * POST /api/oidc/status
 *   action: 'get_status' — 查询 OIDC 环境变量配置状态；带有效管理员 Bearer Token 时一并返回已绑定身份脱敏列表
 *   action: 'unbind' — 解绑指定 (issuer, sub) 或全部 OIDC 身份（需要鉴权）
 */
export async function onRequest(context) {
  const { request, env } = context

  if (request.method === 'OPTIONS') {
    return optionsResponse(request)
  }

  if (request.method !== 'POST') {
    return jsonResponse(request, { code: RES_CODE.FAIL, message: 'Method not allowed' })
  }

  try {
    const authStore = createAuthStore(context)
    const body = await request.json()
    const { action } = body

    if (action === 'get_status') {
      const configured = hasOidcConfig(env)
      let state
      let authenticated = false

      if (request.headers.has('Authorization')) {
        const auth = await requireAuth(request, authStore, env)
        state = auth.state
        authenticated = true
      } else {
        state = await authStore.getState()
      }

      const activeIdentities = configured
        ? state.oidcIdentities.filter((item) => item.issuer === env.OIDC_ISSUER)
        : state.oidcIdentities
      const oidcBound = activeIdentities.length > 0

      if (!authenticated) {
        return jsonResponse(request, {
          code: RES_CODE.SUCCESS,
          data: {
            configured,
            bound: oidcBound
          }
        })
      }

      const identities = state.oidcIdentities.map((item) => ({
        issuer: item.issuer,
        sub: item.sub,
        maskedSub: maskSub(item.sub),
        email: maskEmail(item.email),
        name: item.name || '',
        boundAt: item.boundAt,
        matchesCurrentIssuer: configured ? item.issuer === env.OIDC_ISSUER : false
      }))
      const primary = identities.find((item) => item.matchesCurrentIssuer) || identities[0] || null

      return jsonResponse(request, {
        code: RES_CODE.SUCCESS,
        data: {
          configured,
          bound: oidcBound,
          storageMode: authStore.mode,
          currentIssuerHost: configured ? safeIssuerHost(env.OIDC_ISSUER) : '',
          identities,
          ...(primary ? {
            email: primary.email,
            name: primary.name,
            boundAt: primary.boundAt
          } : {})
        }
      })
    }

    if (action === 'unbind') {
      await requireAuth(request, authStore, env)
      const { issuer = null, sub = null } = body
      if ((issuer && !sub) || (!issuer && sub)) {
        return jsonResponse(request, { code: RES_CODE.FAIL, message: 'Both issuer and sub are required for targeted unbind' })
      }
      const unboundCount = await authStore.unbindOidcIdentity({ issuer, sub })

      return jsonResponse(request, {
        code: RES_CODE.SUCCESS,
        message: 'OIDC identity unbound',
        data: { unboundCount }
      })
    }

    return jsonResponse(request, { code: RES_CODE.FAIL, message: 'Unknown action' })
  } catch (error) {
    return jsonResponse(request, {
      code: RES_CODE.FAIL,
      message: error.message
    })
  }
}

function maskEmail(email) {
  if (!email) return ''
  const [local, domain] = email.split('@')
  if (!domain) return email
  if (local.length <= 2) return `${local[0]}***@${domain}`
  return `${local[0]}${local[1]}***@${domain}`
}

function maskSub(sub) {
  if (!sub) return ''
  if (sub.length <= 8) return `${sub.slice(0, 2)}***`
  return `${sub.slice(0, 4)}…${sub.slice(-4)}`
}

function safeIssuerHost(issuer) {
  try {
    return new URL(issuer).host
  } catch {
    return ''
  }
}

export default { onRequest }
