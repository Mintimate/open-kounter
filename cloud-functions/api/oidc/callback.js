import { createAuthStore, failResponse } from '../_api.js'
import {
  browserCookie, discoverOIDCEndpoints, exchangeOidcCode, hasOidcConfig,
  hashOidcValue, oidcRedirect, randomOidcValue, verifyOidcIdToken
} from '../_oidc.js'

export async function onRequest({ request, env }) {
  if (!hasOidcConfig(env)) return failResponse(request, 'OIDC not configured')
  try {
    if (request.method !== 'GET') throw new Error('Method not allowed')
    const url = new URL(request.url)
    const stateId = url.searchParams.get('state')
    if (!stateId || !/^[A-Za-z0-9_-]{43}$/.test(stateId)) throw new Error('Invalid OIDC state')
    const authStore = createAuthStore({ env })
    const pending = await authStore.peekEphemeral('oidc_state', stateId)
    const cookie = browserCookie(request)
    if (!cookie || !pending?.browserHash || hashOidcValue(cookie) !== pending.browserHash) {
      throw new Error('OIDC browser mismatch')
    }
    const state = await authStore.consumeEphemeral('oidc_state', stateId)
    if (!state || state.state !== stateId || state.issuer !== env.OIDC_ISSUER
      || state.clientId !== env.OIDC_CLIENT_ID || state.redirectUri !== env.OIDC_REDIRECT_URI) {
      throw new Error('OIDC state expired or configuration changed')
    }
    const code = url.searchParams.get('code')
    if (url.searchParams.has('error') || !code) throw new Error('OIDC authorization failed')
    const endpoints = await discoverOIDCEndpoints(env.OIDC_ISSUER)
    const tokens = await exchangeOidcCode(code, state, env, endpoints)
    const identity = await verifyOidcIdToken(tokens.id_token, env, state.nonce, endpoints)

    if (state.mode === 'bind') {
      const current = await authStore.getState()
      const effectiveToken = env.ADMIN_TOKEN || current.token
      if (!effectiveToken || hashOidcValue(effectiveToken) !== state.tokenHash) {
        throw new Error('Administrator authorization expired')
      }
      await authStore.bindOidcIdentity({
        sub: identity.sub,
        issuer: identity.iss,
        email: typeof identity.email === 'string' ? identity.email : '',
        name: typeof identity.name === 'string' ? identity.name : ''
      })
      return oidcRedirect(env, { oidc_bound: 'true' })
    }
    if (state.mode !== 'login') throw new Error('Invalid OIDC mode')
    const current = await authStore.getState()
    const matched = current.oidcIdentities.find((item) => item.issuer === identity.iss && item.sub === identity.sub)
    if (!matched) {
      throw new Error('OIDC identity mismatch')
    }
    const token = env.ADMIN_TOKEN || current.token
    if (!token) throw new Error('Not initialized')
    const sessionId = randomOidcValue()
    const saved = await authStore.putEphemeral('oidc_session', sessionId, {
      sessionId, sub: identity.sub, issuer: identity.iss, boundAt: matched.boundAt,
      tokenHash: hashOidcValue(token)
    }, 60_000)
    if (!saved) throw new Error('OIDC session collision')
    return oidcRedirect(env, { oidc_session: sessionId })
  } catch {
    // Never reflect provider payloads, authorization codes or internal errors in URLs/logs.
    return oidcRedirect(env, { oidc_error: 'OIDC 验证失败或已过期，请重新登录' })
  }
}
