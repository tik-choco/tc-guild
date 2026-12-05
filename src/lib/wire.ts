import { canonicalJson, parseStrictJson } from '@tik-choco/mistsign'
import { isEd25519DidKey, signStringWithDidIdentity, verifyStringWithDid } from '@tik-choco/mistseed/identity/core'
import type { DidSigner } from '@tik-choco/mistsign/agreement'

export const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const maxFrame = 48_000

export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function fields(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

export const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)

export const validDid = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 64 && isEd25519DidKey(value)

export const agreementHash = (value: unknown): value is string =>
  typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value)

export const roomIdLimit = 256
export const roomIdValid = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= roomIdLimit
  && value.trim() === value && !/[\p{Cc}\p{Cs}]/u.test(value)

export function encodeFrame(value: unknown) {
  const bytes = encoder.encode(canonicalJson(value))
  if (bytes.length > maxFrame) throw new Error('frameSize')
  return bytes
}

export function decodeFrame(bytes: unknown): unknown {
  if (!(bytes instanceof Uint8Array) && !(bytes instanceof ArrayBuffer)) return undefined
  if (bytes.byteLength > maxFrame) return undefined
  try {
    const raw = decoder.decode(bytes)
    const parsed = parseStrictJson(raw, 'signature')
    // The shared mistsign JSON parser normalizes duplicate keys and -0.
    if (canonicalJson(parsed) === raw) return parsed
  } catch { /* Only the canonical wire format is accepted. */ }
}

export function base64(bytes: Uint8Array) {
  let text = ''
  for (let start = 0; start < bytes.length; start += 8192) text += String.fromCharCode(...bytes.subarray(start, start + 8192))
  return btoa(text)
}

export function fromBase64(value: string) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0))
}

export type Signed<K extends string, P> = {
  v: 1
  kind: K
  from: string
  payload: P
  signature: string
}

function signaturePayload(value: Omit<Signed<string, unknown>, 'signature'>) {
  return 'tc-guild:v1\n' + canonicalJson(value)
}

export async function sign<K extends string, P>(signer: DidSigner, kind: K, payload: P): Promise<Signed<K, P>> {
  const value = { v: 1 as const, kind, from: signer.did, payload }
  return { ...value, signature: await signStringWithDidIdentity(signer, signaturePayload(value)) }
}

export async function verify<K extends string>(value: unknown, kind: K): Promise<Signed<K, unknown> | undefined> {
  if (!fields(value, 'v', 'kind', 'from', 'payload', 'signature') || value.v !== 1 || value.kind !== kind
    || !validDid(value.from) || typeof value.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(value.signature)) return
  const { from, payload, signature } = value
  try {
    if (await verifyStringWithDid(from, signaturePayload({ v: 1, kind, from, payload }), signature)) {
      return { v: 1, kind, from, payload, signature }
    }
  } catch { /* Invalid key, payload or signature. */ }
}
