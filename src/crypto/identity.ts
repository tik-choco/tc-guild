// Uses the same Web Crypto Ed25519 identity format as gdm-web-world.
import {
  createDidIdentity, didSignerFromIdentity, parseStoredDidIdentity,
} from '@tik-choco/mistseed/identity/core'

const identityKey = 'tc-guild:identity:v1'
export const storagePrefix = 'tc-guild:v1:'

export async function loadIdentity() {
  const load = async () => {
    const raw = localStorage.getItem(identityKey)
    const stored = parseStoredDidIdentity(raw)
    if (raw && !stored) throw new Error('identityInvalid')
    const identity = stored ?? await createDidIdentity()
    if (!stored) localStorage.setItem(identityKey, JSON.stringify(identity))
    return didSignerFromIdentity(identity)
  }
  return navigator.locks ? navigator.locks.request(identityKey, load) : load()
}
