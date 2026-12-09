import { randomUUID } from 'node:crypto'

import { verifyRegistrationResponse } from '@simplewebauthn/server'

import { derivePasskeyUserId } from './_authStore.js'
import { hashAdminToken } from './_authTokens.js'
import {
  consumeManagementToken,
  createAuthStore,
  getEffectiveToken,
  jsonResponse,
  optionsResponse,
  requireAuth,
  RES_CODE,
  validateTokenValue
} from './_api.js'
import { getPasskeyConfig, verifyPasskeyAssertion } from './_passkey.js'

const VERSION = '2.1.0'
const TRANSIENT_TTL_MS = 5 * 60 * 1000

export async function onRequest(context) {
  const { request, env } = context

  if (request.method === 'OPTIONS') {
    return optionsResponse(request)
  }

  if (request.method !== 'POST') {
    return jsonResponse(request, {
      code: RES_CODE.SUCCESS,
      message: 'Open Kounter Passkey API',
      version: VERSION
    })
  }

  try {
    const authStore = createAuthStore(context)
    const rpConfig = getPasskeyConfig(request, env)
    const body = await request.json()
    const { action, data = {} } = body

    let result
    switch (action) {
      case 'get_status':
        result = await handleGetStatus(authStore, data)
        break
      case 'generateRegistrationOptions':
        result = await handleGenerateRegistrationOptions(request, authStore, data, rpConfig, env)
        break
      case 'verifyRegistration':
        result = await handleVerifyRegistration(authStore, data, rpConfig, env)
        break
      case 'generateAuthenticationOptions':
        result = await handleGenerateAuthenticationOptions(authStore, data, rpConfig)
        break
      case 'verifyAuthentication':
        result = await handleVerifyAuthentication(authStore, data, rpConfig, env)
        break
      case 'generateManagementToken':
        result = await handleGenerateManagementToken(authStore, data, rpConfig)
        break
      case 'listCredentials':
        result = await handleListCredentials(request, authStore, data, rpConfig, env)
        break
      case 'renameCredential':
        result = await handleRenameCredential(request, authStore, data, env)
        break
      case 'deleteCredential':
        result = await handleDeleteCredential(request, authStore, data, env)
        break
      case 'cancelChallenge':
        result = await handleCancelChallenge(authStore, data)
        break
      default:
        result = { code: RES_CODE.FAIL, message: 'Unknown action' }
    }

    return jsonResponse(request, result)
  } catch (error) {
    return jsonResponse(request, {
      code: RES_CODE.FAIL,
      message: `Passkey Error: ${error.message}`
    })
  }
}

function validateChallengeId(challengeId) {
  if (typeof challengeId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(challengeId)) {
    throw new Error('Invalid challenge ID')
  }
  return challengeId
}

async function handleGetStatus(authStore, data) {
  const username = typeof data?.username === 'string' && data.username.trim() ? data.username.trim() : 'admin'
  const status = await authStore.getPasskeyStatus(username)
  return {
    code: RES_CODE.SUCCESS,
    data: {
      enabled: status.enabled,
      count: status.count
    }
  }
}

async function resolveRegistrationAuth(request, authStore, data, env) {
  if (request.headers.has('Authorization')) {
    const auth = await requireAuth(request, authStore, env)
    return auth.token
  }
  if (data?.token) {
    await validateTokenValue(data.token, authStore, env)
    return data.token
  }
  return null
}

async function handleGenerateRegistrationOptions(request, authStore, data, rpConfig, env) {
  const { username, label = '' } = data
  const authToken = await resolveRegistrationAuth(request, authStore, data, env)

  if (!username || !authToken) {
    return { code: RES_CODE.FAIL, message: 'Username and token are required' }
  }

  const trimmedLabel = typeof label === 'string' ? label.trim() : ''
  if (trimmedLabel.length > 64) {
    return { code: RES_CODE.FAIL, message: 'Passkey label must be 64 characters or fewer' }
  }

  const userId = await derivePasskeyUserId(username)
  const webAuthnUserID = userId
  const existing = await authStore.preparePasskeyRegistration(username)

  const challengeBytes = new Uint8Array(32)
  crypto.getRandomValues(challengeBytes)
  const challenge = base64URLEncode(challengeBytes)

  const options = {
    rp: {
      name: rpConfig.rpName,
      id: rpConfig.rpID
    },
    user: {
      id: webAuthnUserID,
      name: username,
      displayName: username
    },
    challenge,
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 }
    ],
    timeout: 60000,
    attestation: 'none',
    excludeCredentials: existing.credentials.map((cred) => ({
      id: cred.id,
      type: 'public-key',
      transports: cred.transports || []
    })),
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'required'
    }
  }

  const challengeId = generateUUID()
  const saved = await authStore.putEphemeral('passkey_challenge', challengeId, {
    challenge,
    userId,
    username,
    label: trimmedLabel,
    tokenHash: hashAdminToken(authToken),
    webAuthnUserID,
    purpose: 'registration',
    origin: rpConfig.origin,
    rpID: rpConfig.rpID
  }, TRANSIENT_TTL_MS)
  if (!saved) throw new Error('Challenge ID collision')

  return {
    code: RES_CODE.SUCCESS,
    data: {
      options,
      challengeId
    }
  }
}

async function handleVerifyRegistration(authStore, data, rpConfig, env) {
  const { challengeId, response, label } = data

  if (!challengeId || !response) {
    return { code: RES_CODE.FAIL, message: 'Missing required parameters' }
  }

  validateChallengeId(challengeId)
  const challengeData = await authStore.consumeEphemeral('passkey_challenge', challengeId)
  if (!challengeData) {
    return { code: RES_CODE.FAIL, message: 'Challenge expired or invalid' }
  }

  try {
    if (challengeData.purpose !== 'registration'
      || challengeData.origin !== rpConfig.origin || challengeData.rpID !== rpConfig.rpID) {
      throw new Error('Invalid registration challenge')
    }
    const effectiveToken = await getEffectiveToken(authStore, env)
    const tokenAuthorized = effectiveToken && (challengeData.tokenHash
      ? hashAdminToken(effectiveToken) === challengeData.tokenHash
      : challengeData.token === effectiveToken)
    if (!tokenAuthorized) {
      throw new Error('Unauthorized')
    }

    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challengeData.challenge,
      expectedOrigin: rpConfig.origin,
      expectedRPID: rpConfig.rpID,
      requireUserVerification: true,
      supportedAlgorithmIDs: [-7, -257]
    })
    if (!verification.verified) throw new Error('Registration verification failed')
    const info = verification.registrationInfo
    const requestedLabel = typeof label === 'string' && label.trim()
      ? label.trim()
      : (typeof challengeData.label === 'string' ? challengeData.label.trim() : '')

    const saved = await authStore.registerPasskeyCredential({
      userId: challengeData.userId,
      username: challengeData.username || 'admin',
      credential: {
        id: info.credential.id,
        publicKey: base64URLEncode(info.credential.publicKey),
        publicKeyFormat: 'cose',
        counter: info.credential.counter,
        transports: response.response?.transports || [],
        deviceType: info.credentialDeviceType,
        backedUp: info.credentialBackedUp,
        label: requestedLabel,
        webAuthnUserID: challengeData.webAuthnUserID || challengeData.userId
      }
    })

    return {
      code: RES_CODE.SUCCESS,
      data: {
        verified: true,
        credentialId: response.id,
        label: saved.label
      }
    }
  } catch (error) {
    return { code: RES_CODE.FAIL, message: `Verification failed: ${error.message}` }
  }
}

async function handleGenerateAuthenticationOptions(authStore, data, rpConfig) {
  const { username, purpose = 'authentication' } = data
  if (!['authentication', 'management'].includes(purpose)) throw new Error('Invalid challenge purpose')

  let allowCredentials = []
  let userId = null

  if (username) {
    userId = await derivePasskeyUserId(username)
    const { credentials } = await authStore.listPasskeyCredentials(username)
    if (credentials.length === 0) {
      return { code: RES_CODE.NOT_FOUND, message: 'No passkey found for this user' }
    }

    allowCredentials = credentials.map((credential) => ({
      id: credential.id,
      type: 'public-key',
      transports: credential.transports || []
    }))
  }

  const challengeBytes = new Uint8Array(32)
  crypto.getRandomValues(challengeBytes)
  const challenge = base64URLEncode(challengeBytes)

  const options = {
    challenge,
    timeout: 60000,
    rpId: rpConfig.rpID,
    userVerification: 'required',
    allowCredentials
  }

  const challengeId = generateUUID()
  const saved = await authStore.putEphemeral('passkey_challenge', challengeId, {
    challenge,
    userId,
    purpose,
    origin: rpConfig.origin,
    rpID: rpConfig.rpID
  }, TRANSIENT_TTL_MS)
  if (!saved) throw new Error('Challenge ID collision')

  return {
    code: RES_CODE.SUCCESS,
    data: {
      options,
      challengeId
    }
  }
}

async function verifyAuthentication(authStore, data, rpConfig, purpose) {
  const { challengeId, response } = data
  if (!challengeId || !response?.id) throw new Error('Missing required parameters')
  validateChallengeId(challengeId)
  const challenge = await authStore.consumeEphemeral('passkey_challenge', challengeId)
  if (!challenge || challenge.purpose !== purpose) throw new Error('Challenge expired or invalid')

  const credential = await authStore.getPasskeyCredentialForVerify(response.id)
  if (!credential || (challenge.userId && credential.userId !== challenge.userId)) {
    throw new Error('Credential not allowed')
  }
  const handle = response.response?.userHandle
  if (handle && handle !== (credential.webAuthnUserID || credential.userId)) {
    throw new Error('User handle mismatch')
  }

  const verified = await verifyPasskeyAssertion(response, credential, challenge, rpConfig)
  const committed = await authStore.commitPasskeyCounter({
    credentialId: credential.id,
    userId: credential.userId,
    expectedCounter: credential.counter ?? 0,
    newCounter: verified.newCounter,
    publicKey: base64URLEncode(verified.publicKey),
    publicKeyFormat: 'cose',
    deviceType: verified.credentialDeviceType,
    backedUp: verified.credentialBackedUp
  })
  if (!committed) {
    throw new Error('Passkey signature counter changed concurrently; please retry')
  }
  return { id: credential.userId, username: credential.username || 'admin' }
}

async function handleVerifyAuthentication(authStore, data, rpConfig, env) {
  const user = await verifyAuthentication(authStore, data, rpConfig, 'authentication')
  const token = await getEffectiveToken(authStore, env)
  if (!token) throw new Error('Not initialized')
  return { code: RES_CODE.SUCCESS, data: { verified: true, username: user.username, token } }
}

async function handleGenerateManagementToken(authStore, data, rpConfig) {
  const user = await verifyAuthentication(authStore, data, rpConfig, 'management')
  const managementToken = generateUUID()
  const saved = await authStore.putEphemeral('passkey_management', managementToken, {
    userId: user.id,
    verificationVersion: 1
  }, TRANSIENT_TTL_MS)
  if (!saved) throw new Error('Management token collision')
  return { code: RES_CODE.SUCCESS, data: { managementToken, username: user.username } }
}

async function handleListCredentials(request, authStore, data, rpConfig, env) {
  const { username } = data

  if (!username) {
    return { code: RES_CODE.FAIL, message: 'Username is required' }
  }

  await requireAuth(request, authStore, env)
  const webAuthnUserID = await derivePasskeyUserId(username)
  const { credentials } = await authStore.listPasskeyCredentials(username)
  return {
    code: RES_CODE.SUCCESS,
    data: credentials.map((credential) => ({
      id: credential.id,
      label: credential.label || '',
      deviceType: credential.deviceType,
      backedUp: credential.backedUp,
      createdAt: credential.createdAt,
      lastUsedAt: credential.lastUsedAt
    })),
    meta: {
      rpId: rpConfig.rpID,
      userId: webAuthnUserID
    }
  }
}

async function handleRenameCredential(request, authStore, data, env) {
  const { credentialId, username = 'admin', label } = data
  if (!credentialId || !username) {
    return { code: RES_CODE.FAIL, message: 'Credential ID and username are required' }
  }
  const trimmed = typeof label === 'string' ? label.trim() : ''
  if (!trimmed || trimmed.length > 64) {
    return { code: RES_CODE.FAIL, message: 'Passkey label must be 1 to 64 characters' }
  }
  await requireAuth(request, authStore, env)
  const updated = await authStore.renamePasskeyCredential({ username, credentialId, label: trimmed })
  if (!updated) {
    return { code: RES_CODE.NOT_FOUND, message: 'Credential not found' }
  }
  return {
    code: RES_CODE.SUCCESS,
    data: { updated: true, credentialId, label: trimmed }
  }
}

async function handleDeleteCredential(request, authStore, data, env) {
  const { credentialId, username, managementToken } = data

  if (!credentialId || !username) {
    return { code: RES_CODE.FAIL, message: 'Credential ID and username are required' }
  }

  const userId = await derivePasskeyUserId(username)
  if (request.headers.has('Authorization')) {
    await requireAuth(request, authStore, env)
  } else if (managementToken) {
    const grant = await consumeManagementToken(authStore, managementToken)
    if (!grant || grant.userId !== userId) {
      return { code: RES_CODE.FAIL, message: 'Invalid or expired management token' }
    }
  } else {
    return { code: RES_CODE.FAIL, message: 'Authentication or management token required' }
  }

  const deleted = await authStore.deletePasskeyCredential({ username, credentialId })
  if (!deleted) {
    return { code: RES_CODE.NOT_FOUND, message: 'Credential not found' }
  }

  return {
    code: RES_CODE.SUCCESS,
    data: { deleted: true }
  }
}

async function handleCancelChallenge(authStore, data) {
  if (data?.challengeId) {
    const challengeId = validateChallengeId(data.challengeId)
    await authStore.cancelEphemeral('passkey_challenge', challengeId)
  }
  return {
    code: RES_CODE.SUCCESS,
    message: 'Challenge cleared'
  }
}

function generateUUID() {
  return randomUUID().replace(/-/g, '')
}

function base64URLEncode(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let index = 0; index < bytes.length; index++) {
    binary += String.fromCharCode(bytes[index])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

export default { onRequest }
