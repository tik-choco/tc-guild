import { storage_kv_get, storage_kv_set } from '@tik-choco/mistlib-web'
import { parseStoredDidIdentity, SHARED_IDENTITY_CID_KEY } from '@tik-choco/mistseed/identity'
import { deleteLocalFile, readLocalFile } from './localBlocks'

// The shared identity record holds the private key. It must stay in mistlib's key-value store, which is local to
// this origin, and never reach the content-addressed storage (storage_add, storage_get), which peers take part in.
// Every tc-* app on the origin uses these names.
export const sharedIdentityKvKey = 'tc-shared-did-identity-v1'
export const sharedIdentityKvPointer = 'kv:' + sharedIdentityKvKey

const decoder = new TextDecoder()
const parse = (bytes: Uint8Array) => parseStoredDidIdentity(decoder.decode(bytes))
export const sharedIdentityPointer = () => localStorage.getItem(SHARED_IDENTITY_CID_KEY)?.trim() || undefined

async function readSaved() {
  const bytes = await storage_kv_get(sharedIdentityKvKey)
  if (bytes && !parse(bytes)) throw new Error('identityUnreadable')
  return bytes
}

export async function storeSharedIdentity(bytes: Uint8Array) {
  // There is one entry, so anything else would overwrite the key.
  if (!parse(bytes)) throw new TypeError('Only the shared identity record can be stored here')
  await storage_kv_set(sharedIdentityKvKey, bytes)
  return sharedIdentityKvPointer
}

async function readEarlierRecord(cid: string) {
  const bytes = await readLocalFile(cid)
  if (bytes && !parse(bytes)) throw new Error('identityUnreadable')
  return bytes
}

/**
 * The shared record. Undefined when this device does not have it; throws when it may exist but cannot be read.
 * Call it after the node has started.
 *
 * Earlier versions kept the record as blocks and their CID as the pointer. Such a record is read from this device only
 * and moved. A failed move leaves the blocks and the pointer, so the next start tries again.
 */
export async function readSharedIdentity() {
  const pointer = sharedIdentityPointer()
  const saved = await readSaved()
  const cid = pointer === sharedIdentityKvPointer ? undefined : pointer
  // A record that was already moved wins: an older app that could not read it may have shared a DID of its own.
  const record = saved ?? (cid ? await readEarlierRecord(cid) : undefined)
  if (!record || pointer === sharedIdentityKvPointer) return record
  try {
    if (!saved) await storeSharedIdentity(record)
    const copy = await readSaved()
    if (!copy || parse(copy)?.privateKeyPkcs8 !== parse(record)?.privateKeyPkcs8) throw new Error('identityUnreadable')
    if (cid && await readEarlierRecord(cid)) await deleteLocalFile(cid)
    if (sharedIdentityPointer() === pointer) localStorage.setItem(SHARED_IDENTITY_CID_KEY, sharedIdentityKvPointer)
  } catch {
    console.warn('tc-guild: the shared identity record was not moved; the next start tries again')
  }
  return record
}
