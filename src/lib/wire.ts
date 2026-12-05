import { canonicalJson, parseStrictJson } from '@tik-choco/mistseed/envelope'
import { isEd25519DidKey } from '@tik-choco/mistseed/identity/core'

export const encoder = new TextEncoder()
export const maxFrame = 48_000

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
    return parseStrictJson(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
  } catch { /* Invalid JSON is ignored. */ }
}

export function base64(bytes: Uint8Array) {
  let text = ''
  for (let start = 0; start < bytes.length; start += 8192) text += String.fromCharCode(...bytes.subarray(start, start + 8192))
  return btoa(text)
}

export function fromBase64(value: string) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0))
}
