import { createHash } from 'node:crypto'

export function hashAdminToken(token) {
  return createHash('sha256').update(token).digest('base64url')
}

// Older registration challenges used the administrator's token directly as their binding.
export function sanitizeLegacyEphemeral(kind, value) {
  const { token, ...payload } = value
  if (kind === 'passkey_challenge' && typeof token === 'string' && token && !payload.tokenHash) {
    payload.tokenHash = hashAdminToken(token)
  }
  return payload
}
