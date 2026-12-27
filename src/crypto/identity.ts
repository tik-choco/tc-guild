import {
  DEFAULT_LEGACY_KEYS, didSignerFromIdentity, ensureSharedDidIdentity, getStoredDidIdentity, parseStoredDidIdentity,
  SHARED_IDENTITY_CID_KEY,
} from '@tik-choco/mistseed/identity'
import { ensureNode } from '@tik-choco/mistseed/node'
import { readSharedIdentity, sharedIdentityPointer, storeSharedIdentity } from '../lib/identityStorage'
import { appName } from '../lib/mistClient'

export const storagePrefix = 'tc-guild:v2:'
/** mistseed's name for this app's copy of the identity. */
const mirrorKey = appName + '-did-identity-v1'

/**
 * mistseed answers a failed read by creating a DID and overwriting the shared record. So the record is read here first,
 * and mistseed is called only when this device certainly has none. Without a pointer, mistseed would ignore a record.
 */
async function resolveIdentity() {
  const own = () => getStoredDidIdentity({ app: appName })
  let record: Uint8Array | undefined
  try {
    await ensureNode()
    record = await readSharedIdentity()
  } catch (error) {
    const identity = own()
    if (identity) return identity
    throw new Error('identityUnreadable', { cause: error })
  }
  const shared = record && parseStoredDidIdentity(new TextDecoder().decode(record))
  if (shared) {
    try { localStorage.setItem(mirrorKey, JSON.stringify(shared)) }
    catch { /* the shared record remains */ }
    return shared
  }
  // The pointer says that a DID exists. Without the record or a copy of it, a new one would replace it.
  if (sharedIdentityPointer() && !own()
    && !DEFAULT_LEGACY_KEYS.some(key => parseStoredDidIdentity(localStorage.getItem(key)))) throw new Error('identityUnreadable')
  return ensureSharedDidIdentity({ app: appName, backend: { retrieve: async () => undefined, store: storeSharedIdentity } })
}

export async function loadIdentity() {
  const identity = await (navigator.locks ? navigator.locks.request(SHARED_IDENTITY_CID_KEY, resolveIdentity) : resolveIdentity())
  return didSignerFromIdentity(identity)
}
