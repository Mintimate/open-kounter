import { createPostgresAuthStore } from './_postgresAuthStore.js'

export async function derivePasskeyUserId(username) {
  const source = new TextEncoder().encode(`open-kounter-passkey:${username}`)
  const digest = await crypto.subtle.digest('SHA-256', source)
  return Buffer.from(digest).toString('base64url')
}

export function createAuthStore(context) {
  return createPostgresAuthStore(context.env)
}
