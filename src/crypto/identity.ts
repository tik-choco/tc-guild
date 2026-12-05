import { SHARED_IDENTITY_CID_KEY, didSignerFromIdentity, ensureSharedDidIdentity, nodeStorageBackend } from '@tik-choco/mistseed/identity'
import { appName } from '../lib/mistClient'

export const storagePrefix = 'tc-guild:v2:'

export async function loadIdentity() {
  const backend = await nodeStorageBackend()
  const load = () => ensureSharedDidIdentity({ app: appName, backend })
  const identity = await (navigator.locks ? navigator.locks.request(SHARED_IDENTITY_CID_KEY, load) : load())
  return didSignerFromIdentity(identity)
}
