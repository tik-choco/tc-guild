import { canonicalJson, envelopeSigningString, signEnvelope, verifyEnvelope } from '@tik-choco/mistseed/envelope'
import type { DelegationV1, DidSigner, NonceCache } from '@tik-choco/mistseed/envelope'
import { signStringWithDidIdentity, verifyStringWithDid } from '@tik-choco/mistseed/identity/core'
import { base64, decodeFrame, encodeFrame, encoder, fields, fromBase64, maxFrame, object, uuid, validDid } from './wire'
import { publicRoom } from './room'
import { hybridField, readHybridOffer } from './hybridOffer'
import type { HybridOffer, HybridSuite } from './hybridOffer'

export type Endpoints = { sender: string; recipient: string }
const proofType = 'tc-guild:channel-proof'

export const newChannelKey = () => crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])

export async function makeProof(signer: DidSigner, { sender, recipient }: Endpoints, challenge: string, key: CryptoKey, delegation?: DelegationV1, offer?: HybridOffer) {
  const proof = await signEnvelope(signer, {
    kind: 'peer', type: proofType, roomId: publicRoom, peerId: sender, toPeerId: recipient, delegation,
    body: { challenge, key: base64(new Uint8Array(await crypto.subtle.exportKey('raw', key))) },
  })
  if (!offer) return proof
  // Envelope v2 readers keep signed fields they do not know. An older Guild ignores the offer and uses P-256 only,
  // while nobody can remove the offer on the way without breaking the signature.
  const extended = { ...proof, [hybridField]: offer }
  return { ...extended, signature: await signStringWithDidIdentity(signer, envelopeSigningString(extended)) }
}

/** `key` is the P-256 key of the older protocol. It must not be used when `hybrid` is present, whatever its value. */
export async function readProof(
  bytes: Uint8Array, { sender, recipient }: Endpoints, challenge: string, privateKey: CryptoKey,
  nonces: NonceCache,
) {
  const proof = await verifyEnvelope(bytes, {
    channel: 'peer', roomId: publicRoom, senderPeerId: sender, selfPeerId: recipient, nonces,
  })
  if (!proof.ok) return
  const { envelope, leaf } = proof
  const body = envelope.body
  if (envelope.type !== proofType || envelope.toPeerId !== recipient || !fields(body, 'challenge', 'key')
    || body.challenge !== challenge || !uuid(body.challenge) || typeof body.key !== 'string' || body.key.length !== 88) return
  try {
    const key = await deriveKey({ sender, recipient }, body.key, privateKey)
    if (nonces.admit(envelope) === 'admitted') {
      return { did: leaf, key, delegation: envelope.delegation, publicKey: body.key, hybrid: readHybridOffer(envelope) }
    }
  } catch { /* The public key is invalid. */ }
}

export async function agreeP256(publicKey: string, privateKey: CryptoKey) {
  const remote = await crypto.subtle.importKey('raw', fromBase64(publicKey), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  return crypto.subtle.deriveBits({ name: 'ECDH', public: remote }, privateKey, 256)
}

async function deriveKey({ sender, recipient }: Endpoints, publicKey: string, privateKey: CryptoKey) {
  const bits = await agreeP256(publicKey, privateKey)
  const material = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: encoder.encode('tc-guild:channel:v1'),
    info: encoder.encode([sender, recipient].sort().join('/')),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

function packetContext({ sender, recipient }: Endpoints, suite?: HybridSuite) {
  return encoder.encode((suite ? 'tc-guild:private:v2/' + suite + '/' : 'tc-guild:private:v1/') + sender + '/' + recipient)
}

function privateSigningString(value: object) {
  return 'tc-guild:v1\n' + canonicalJson(value)
}

export async function signPrivate(signer: DidSigner, to: string, message: object) {
  const value = { v: 1 as const, kind: 'private' as const, from: signer.did, payload: { to, message } }
  return { ...value, signature: await signStringWithDidIdentity(signer, privateSigningString(value)) }
}

export async function makePacket(key: CryptoKey, endpoints: Endpoints, signer: DidSigner, to: string, message: object, suite?: HybridSuite) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plain = encodeFrame(await signPrivate(signer, to, message))
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: packetContext(endpoints, suite) }, key, plain)
  return { kind: 'packet', iv: base64(iv), data: base64(new Uint8Array(bytes)) }
}

export async function openPacket(value: unknown, key: CryptoKey, endpoints: Endpoints, from: string, self: string, suite?: HybridSuite) {
  if (!fields(value, 'kind', 'iv', 'data') || value.kind !== 'packet' || typeof value.iv !== 'string'
    || value.iv.length !== 16 || typeof value.data !== 'string' || value.data.length > maxFrame) return
  try {
    const iv = fromBase64(value.iv)
    if (iv.byteLength !== 12) return
    const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: packetContext(endpoints, suite) }, key, fromBase64(value.data))
    return await readPrivate(decodeFrame(bytes), from, self)
  } catch { /* Wrong recipient, wrong session or tampered packet. */ }
}

export async function readPrivate(value: unknown, from: string, self: string) {
  if (!fields(value, 'v', 'kind', 'from', 'payload', 'signature') || value.v !== 1 || value.kind !== 'private'
    || value.from !== from || !validDid(value.from) || !fields(value.payload, 'to', 'message')
    || value.payload.to !== self || !object(value.payload.message)
    || typeof value.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(value.signature)) return
  const { signature, ...unsigned } = value
  try {
    if (await verifyStringWithDid(from, privateSigningString(unsigned), signature)) return value.payload.message
  } catch { /* Invalid signature or payload. */ }
}
