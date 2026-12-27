import { fields, uuid } from './wire'

/** Names P-256 ECDH + ML-KEM-768 + HKDF-SHA-256 + AES-256-GCM. A different combination needs a new name. */
export const hybridSuite = 'p256-mlkem768'
export type HybridSuite = typeof hybridSuite
export const hybridVersion = 2
/** Signed top-level field of the channel proof. Its presence alone tells that the peer is not an older Guild. */
export const hybridField = 'tc-guild:hybrid'

export type HybridOffer = { version: typeof hybridVersion; suite: HybridSuite; nonce: string; kem: string }

export const base64Bytes = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length === Math.ceil(length / 3) * 4 && /^[A-Za-z0-9+/]+={0,2}$/.test(value)

/** Undefined only when the signed proof has no offer at all, as an older Guild sends it. */
export function readHybridOffer(envelope: object): HybridOffer | 'unsupported' | undefined {
  if (!Object.hasOwn(envelope, hybridField)) return
  const value = (envelope as Record<string, unknown>)[hybridField]
  if (!fields(value, 'version', 'suite', 'nonce', 'kem') || value.version !== hybridVersion || value.suite !== hybridSuite
    || !uuid(value.nonce) || !base64Bytes(value.kem, 1184)) return 'unsupported'
  return { version: hybridVersion, suite: hybridSuite, nonce: value.nonce, kem: value.kem }
}
