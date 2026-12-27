// Key agreement that stays secret unless both P-256 ECDH and ML-KEM-768 are broken.
// Both sides send an offer inside the signed channel proof. The side with the greater peer ID then encapsulates
// to the other side's ML-KEM key and returns a signed accept, which carries everything the other side needs.
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { canonicalJson, signEnvelope, verifyEnvelope } from '@tik-choco/mistseed/envelope'
import type { DelegationV1, DidSigner, NonceCache } from '@tik-choco/mistseed/envelope'
import { base64Bytes, hybridSuite, hybridVersion as version } from './hybridOffer'
import type { HybridOffer } from './hybridOffer'
import { agreeP256, newChannelKey } from './privateChannel'
import type { Endpoints } from './privateChannel'
import { publicRoom } from './room'
import { base64, encoder, fields, fromBase64, uuid } from './wire'

export const acceptType = 'tc-guild:channel-accept'

export type HybridKeys = { ecdh: CryptoKeyPair; kem: { publicKey: Uint8Array; secretKey: Uint8Array } }
/** Public values. `nonce`, `publicKey` and `kem` come from the side that decapsulates, the others from the side that encapsulates. */
export type HybridAgreement = {
  nonce: string; publicKey: string; kem: string
  acceptNonce: string; acceptKey: string; ciphertext: string; confirm: string
}

export async function newHybridKeys(): Promise<HybridKeys> {
  return { ecdh: await newChannelKey(), kem: ml_kem768.keygen() }
}

const exportP256 = async (key: CryptoKey) => base64(new Uint8Array(await crypto.subtle.exportKey('raw', key)))

/** `nonce` is the sender's own challenge, so the answer can be tied to this connection. */
export function makeHybridOffer(keys: HybridKeys, nonce: string): HybridOffer {
  return { version, suite: hybridSuite, nonce, kem: base64(keys.kem.publicKey) }
}

type Party = { peer: string; did: string }

/** The key and the confirmation depend on the suite, its version, both parties and every exchanged public value. */
async function derive(kemSecret: Uint8Array, ecdhSecret: ArrayBuffer, offering: Party, accepting: Party,
  { nonce, publicKey, kem, acceptNonce, acceptKey, ciphertext }: Omit<HybridAgreement, 'confirm'>) {
  const transcript = canonicalJson({
    version, suite: hybridSuite, room: publicRoom, offering, accepting, nonce, publicKey, kem, acceptNonce, acceptKey, ciphertext,
  })
  const hash = base64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(transcript))))
  const secret = new Uint8Array(64)
  secret.set(kemSecret)
  secret.set(new Uint8Array(ecdhSecret), 32)
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
  const params = (use: string) => ({
    name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('tc-guild:channel:v2'),
    info: encoder.encode([hybridSuite, use, hash].join('/')),
  })
  const [key, confirmKey] = await Promise.all([
    crypto.subtle.deriveKey(params('packet'), material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    crypto.subtle.deriveKey(params('confirm'), material, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify']),
  ])
  return { key, confirmKey, confirmed: encoder.encode(hash) }
}

/** Encapsulates to the offer in a verified proof from `sender`. Undefined when its keys are invalid. */
export async function acceptHybrid({ sender, recipient }: Endpoints, proof: { did: string; publicKey: string; offer: HybridOffer },
  keys: HybridKeys, selfDid: string, acceptNonce: string) {
  try {
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(fromBase64(proof.offer.kem))
    const values = {
      nonce: proof.offer.nonce, publicKey: proof.publicKey, kem: proof.offer.kem,
      acceptNonce, acceptKey: await exportP256(keys.ecdh.publicKey), ciphertext: base64(cipherText),
    }
    const { key, confirmKey, confirmed } = await derive(sharedSecret, await agreeP256(proof.publicKey, keys.ecdh.privateKey),
      { peer: sender, did: proof.did }, { peer: recipient, did: selfDid }, values)
    const confirm = base64(new Uint8Array(await crypto.subtle.sign('HMAC', confirmKey, confirmed)))
    return { key, agreement: { ...values, confirm } satisfies HybridAgreement }
  } catch { /* A public key is invalid. */ }
}

/** Can be repeated for the same agreement when the first accept was lost. */
export function signAccept(signer: DidSigner, { sender, recipient }: Endpoints, agreement: HybridAgreement, delegation?: DelegationV1) {
  const { nonce, acceptNonce, acceptKey, ciphertext, confirm } = agreement
  return signEnvelope(signer, {
    kind: 'peer', type: acceptType, roomId: publicRoom, peerId: sender, toPeerId: recipient, delegation,
    body: { version, suite: hybridSuite, challenge: nonce, nonce: acceptNonce, key: acceptKey, ciphertext, confirm },
  })
}

/** Reads the answer to an offer made with `challenge` as its nonce. */
export async function readAccept(bytes: Uint8Array, { sender, recipient }: Endpoints, challenge: string, keys: HybridKeys,
  selfDid: string, nonces: NonceCache) {
  const verified = await verifyEnvelope(bytes, {
    channel: 'peer', roomId: publicRoom, senderPeerId: sender, selfPeerId: recipient, nonces,
  })
  if (!verified.ok) return
  const { envelope, leaf } = verified
  const body: unknown = envelope.body
  if (envelope.type !== acceptType || envelope.toPeerId !== recipient
    || !fields(body, 'version', 'suite', 'challenge', 'nonce', 'key', 'ciphertext', 'confirm')
    || body.version !== version || body.suite !== hybridSuite || body.challenge !== challenge || !uuid(body.nonce)
    || !base64Bytes(body.key, 65) || !base64Bytes(body.ciphertext, 1088) || !base64Bytes(body.confirm, 32)) return
  try {
    const values = {
      nonce: challenge, publicKey: await exportP256(keys.ecdh.publicKey), kem: base64(keys.kem.publicKey),
      acceptNonce: body.nonce, acceptKey: body.key, ciphertext: body.ciphertext,
    }
    // A wrong ciphertext gives a different secret instead of an error, and the confirmation then fails.
    const secret = ml_kem768.decapsulate(fromBase64(body.ciphertext), keys.kem.secretKey)
    const { key, confirmKey, confirmed } = await derive(secret, await agreeP256(values.acceptKey, keys.ecdh.privateKey),
      { peer: recipient, did: selfDid }, { peer: sender, did: leaf }, values)
    if (!await crypto.subtle.verify('HMAC', confirmKey, fromBase64(body.confirm), confirmed)) return
    if (nonces.admit(envelope) !== 'admitted') return
    return { did: leaf, key, delegation: envelope.delegation, agreement: { ...values, confirm: body.confirm } satisfies HybridAgreement }
  } catch { /* A public key or the ciphertext is invalid. */ }
}
