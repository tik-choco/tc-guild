import type { DidSigner } from '@tik-choco/mistsign/agreement'
import {
  base64, decodeFrame, encodeFrame, encoder, fields, fromBase64, object, sign, uuid, verify,
} from './wire'

type Endpoints = { sender: string; recipient: string }
type Proof = Endpoints & { challenge: string; key: string }

export const newChannelKey = () => crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])

export async function makeProof(signer: DidSigner, endpoints: Endpoints, challenge: string, key: CryptoKey) {
  return sign(signer, 'peer-proof', {
    ...endpoints, challenge, key: base64(new Uint8Array(await crypto.subtle.exportKey('raw', key))),
  })
}

export async function readProof(value: unknown, endpoints: Endpoints, challenge: string, privateKey: CryptoKey) {
  const proof = await verify(value, 'peer-proof')
  const body = proof?.payload
  if (!proof || !fields(body, 'sender', 'recipient', 'challenge', 'key') || body.sender !== endpoints.sender
    || body.recipient !== endpoints.recipient || body.challenge !== challenge || !uuid(body.challenge)
    || typeof body.key !== 'string' || body.key.length !== 88) return
  try {
    const key = await deriveKey(body as Proof, privateKey)
    return { did: proof.from, key }
  } catch { /* The public key is invalid. */ }
}

async function deriveKey(proof: Proof, privateKey: CryptoKey) {
  const remote = await crypto.subtle.importKey('raw', fromBase64(proof.key), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: remote }, privateKey, 256)
  const material = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: encoder.encode('tc-guild:channel:v1'),
    info: encoder.encode([proof.sender, proof.recipient].sort().join('/')),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

function packetContext({ sender, recipient }: Endpoints) {
  return encoder.encode('tc-guild:private:v1/' + sender + '/' + recipient)
}

export async function makePacket(key: CryptoKey, endpoints: Endpoints, signer: DidSigner, to: string, message: object) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plain = encodeFrame(await sign(signer, 'private', { to, message }))
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: packetContext(endpoints) }, key, plain)
  return { kind: 'packet', iv: base64(iv), data: base64(new Uint8Array(bytes)) }
}

export async function openPacket(value: unknown, key: CryptoKey, endpoints: Endpoints, from: string, self: string) {
  if (!fields(value, 'kind', 'iv', 'data') || value.kind !== 'packet' || typeof value.iv !== 'string'
    || value.iv.length !== 16 || typeof value.data !== 'string' || value.data.length > 48_000) return
  try {
    const iv = fromBase64(value.iv)
    if (iv.byteLength !== 12) return
    const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: packetContext(endpoints) }, key, fromBase64(value.data))
    return await readPrivate(decodeFrame(bytes), from, self)
  } catch { /* Wrong recipient, wrong session or tampered packet. */ }
}

export async function readPrivate(value: unknown, from: string, self: string) {
  const envelope = await verify(value, 'private')
  if (!envelope || envelope.from !== from || !fields(envelope.payload, 'to', 'message')
    || envelope.payload.to !== self || !object(envelope.payload.message)) return
  return envelope.payload.message
}
