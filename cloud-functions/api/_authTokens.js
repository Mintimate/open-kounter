import { createHash } from 'node:crypto'

export function hashAdminToken(token) {
  return createHash('sha256').update(token).digest('base64url')
}
