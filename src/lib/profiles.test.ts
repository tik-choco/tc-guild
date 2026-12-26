import { canonicalJson } from '@tik-choco/mistseed/envelope'
import { createDidIdentity, didSignerFromIdentity, saveDelegation, signDelegation } from '@tik-choco/mistseed/identity'
import { buildProfileEnvelope, publishSharedProfile, readSharedProfile } from '@tik-choco/mistseed/profile'
import { afterEach, expect, it, vi } from 'vitest'
import { openProfiles } from './profiles'
import { encoder } from './wire'

const files = vi.hoisted(() => new Map<string, Uint8Array>())
vi.mock('@tik-choco/mistlib-web', () => ({
  storage_get: async (cid: string) => files.get(cid),
  storage_add_pinned: async (_name: string, bytes: Uint8Array) => {
    const cid = 'stored-' + files.size
    files.set(cid, bytes)
    return cid
  },
}))
vi.mock('@tik-choco/mistseed/node', () => ({ ensureNode: async () => {} }))

afterEach(() => {
  files.clear()
  vi.unstubAllGlobals()
})

function stubBrowserStorage() {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
  })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('navigator', {})
}

it('loads and updates the shared profile for the verified root and ignores a foreign profile pointer', async () => {
  const [root, leaf, sibling, foreign] = await Promise.all(Array.from({ length: 4 }, () => createDidIdentity()))
  stubBrowserStorage()

  saveDelegation(await signDelegation(root, leaf.did))
  const otherApp = { app: 'tc-example' }
  const shared = await buildProfileEnvelope(sibling, {
    now: Date.now(), delegation: await signDelegation(root, sibling.did),
    body: { displayName: 'Shared name', bio: 'Keep this text' },
  })
  files.set('shared', encoder.encode(canonicalJson(shared)))
  publishSharedProfile('shared', otherApp)

  const profiles = openProfiles(await didSignerFromIdentity(leaf), vi.fn())
  try {
    await vi.waitFor(() => expect(profiles.find(leaf.did)?.body.displayName).toBe('Shared name'))
    expect(profiles.rootFor(leaf.did)).toBe(root.did)
    await profiles.save('Guild name')
    const cid = readSharedProfile(otherApp)?.cid
    expect(cid).toBe('stored-1')
    expect(profiles.find(leaf.did)).toMatchObject({
      body: { displayName: 'Guild name', bio: 'Keep this text' }, leaf: leaf.did, person: root.did,
      envelope: { rev: 2 },
    })

    const unrelated = await buildProfileEnvelope(foreign, { now: Date.now(), body: { displayName: 'Unrelated' } })
    files.set('foreign', encoder.encode(canonicalJson(unrelated)))
    publishSharedProfile('foreign', otherApp)
    await profiles.save('Another update')
    expect(profiles.find(leaf.did)).toMatchObject({ body: { bio: 'Keep this text' }, envelope: { rev: 3 } })
    expect(profiles.find(foreign.did)).toBeUndefined()
  } finally {
    profiles.dispose()
  }
})
