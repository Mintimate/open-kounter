import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { isoCBOR } from '@simplewebauthn/server/helpers'

export const origin = 'https://review.example'
const rpID = new URL(origin).hostname
const hash = (value) => createHash('sha256').update(value).digest()
export function fixture() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = publicKey.export({ format: 'jwk' })
  const publicKeyBytes = isoCBOR.encode(new Map([
    [1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))], [-3, new Uint8Array(Buffer.from(jwk.y, 'base64url'))]
  ]))
  const id = randomBytes(32).toString('base64url')
  const userId = hash('open-kounter-passkey:admin').toString('base64url')
  return { id, userId, privateKey, publicKeyBytes }
}
export function registrationResponse(f, challenge, { flags = 0x45, requestOrigin = origin, rp = rpID } = {}) {
  const id = Buffer.from(f.id, 'base64url')
  const length = Buffer.alloc(2); length.writeUInt16BE(id.length)
  const authData = Buffer.concat([hash(rp), Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), length, id, f.publicKeyBytes])
  const attestation = isoCBOR.encode(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]]))
  return { id: f.id, rawId: f.id, type: 'public-key', response: {
    clientDataJSON: Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin: requestOrigin })).toString('base64url'),
    attestationObject: Buffer.from(attestation).toString('base64url'), transports: ['internal']
  } }
}
export function assertionResponse(f, challenge, { flags = 0x05, requestOrigin = origin, rp = rpID, count = 1 } = {}) {
  const counterBytes = Buffer.alloc(4); counterBytes.writeUInt32BE(count)
  const authenticatorData = Buffer.concat([hash(rp), Buffer.from([flags]), counterBytes])
  const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: requestOrigin }))
  const signature = sign('sha256', Buffer.concat([authenticatorData, hash(clientDataJSON)]), f.privateKey)
  return { id: f.id, rawId: f.id, type: 'public-key', response: {
    clientDataJSON: clientDataJSON.toString('base64url'), authenticatorData: authenticatorData.toString('base64url'),
    signature: signature.toString('base64url'), userHandle: f.userId
  } }
}
