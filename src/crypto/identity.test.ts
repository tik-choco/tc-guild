import {
  createDidIdentity, ensureSharedDidIdentity, parseStoredDidIdentity, SHARED_IDENTITY_CID_KEY,
} from '@tik-choco/mistseed/identity'
import type { DidIdentity } from '@tik-choco/mistseed/identity'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sharedIdentityKvKey, sharedIdentityKvPointer } from '../lib/identityStorage'
import { encoder } from '../lib/wire'
import { loadIdentity } from './identity'

const mist = vi.hoisted(() => ({
  storage_add: vi.fn(), storage_add_pinned: vi.fn(), storage_get: vi.fn(), storage_kv_get: vi.fn(), storage_kv_set: vi.fn(),
}))
const ensureNode = vi.hoisted(() => vi.fn())
vi.mock('@tik-choco/mistlib-web', () => mist)
vi.mock('@tik-choco/mistseed/node', async importOriginal => ({
  ...await importOriginal<typeof import('@tik-choco/mistseed/node')>(), ensureNode,
}))

const mirrorKey = 'tc-guild-did-identity-v1'
const root = 'bafyrei' + 'b'.repeat(52)
const chunk = 'bafkrei' + 'a'.repeat(52)
const kv = new Map<string, Uint8Array>()
const local = new Map<string, string>()
/** The blocks mistlib wrote, as files of the origin. */
const blocks = new Map<string, Uint8Array>()
let blockError: string | undefined
let removeError: string | undefined
let warn: ReturnType<typeof vi.spyOn>

const decoder = new TextDecoder()
const bytesOf = (identity: DidIdentity) => encoder.encode(JSON.stringify(identity))
const saved = () => parseStoredDidIdentity(decoder.decode(kv.get(sharedIdentityKvKey)))?.did
const pointer = () => local.get(SHARED_IDENTITY_CID_KEY)
const mirror = () => parseStoredDidIdentity(local.get(mirrorKey))?.did
const loadDid = async () => (await loadIdentity()).did

/** A record in the earlier format. */
function shareAsBlocks(identity: DidIdentity) {
  blocks.set(chunk, bytesOf(identity))
  blocks.set(root, encoder.encode('\u0081x;' + chunk))
  local.set(SHARED_IDENTITY_CID_KEY, root)
}

beforeEach(() => {
  vi.resetAllMocks()
  for (const map of [kv, local, blocks]) map.clear()
  blockError = removeError = undefined
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  mist.storage_kv_set.mockImplementation(async (key: string, bytes: Uint8Array) => { kv.set(key, bytes) })
  mist.storage_kv_get.mockImplementation(async (key: string) => kv.get(key))
  const find = (name: string) => {
    if (blockError) throw new DOMException('failed', blockError)
    const content = blocks.get(name)
    if (!content) throw new DOMException('missing', 'NotFoundError')
    return content
  }
  const directory = {
    getDirectoryHandle: async () => directory,
    getFileHandle: async (name: string) => {
      const content = find(name)
      return { getFile: async () => ({ arrayBuffer: async () => content.slice().buffer }) }
    },
    removeEntry: async (name: string) => {
      find(name)
      if (removeError) throw new DOMException('locked', removeError)
      blocks.delete(name)
    },
  }
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => directory } })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => { local.set(key, value) },
  })
})

afterEach(() => {
  // The key never reaches the content-addressed storage or the console.
  for (const call of [mist.storage_add, mist.storage_add_pinned, mist.storage_get]) expect(call).not.toHaveBeenCalled()
  expect(JSON.stringify(warn.mock.calls)).not.toContain('privateKey')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('creates the shared DID in the key-value store and keeps using it', async () => {
  const did = await loadDid()
  expect(pointer()).toBe(sharedIdentityKvPointer)
  expect(saved()).toBe(did)
  local.delete(mirrorKey)
  expect(await loadDid()).toBe(did)
  expect(ensureNode.mock.invocationCallOrder[0]).toBeLessThan(mist.storage_kv_get.mock.invocationCallOrder[0])
})

it('uses the DID that another app on the origin shared', async () => {
  const other = await ensureSharedDidIdentity({ app: 'tc-example', backend: {
    store: async bytes => { kv.set(sharedIdentityKvKey, bytes); return sharedIdentityKvPointer },
    retrieve: async () => undefined,
  } })
  expect(await loadDid()).toBe(other.did)
})

it('moves an earlier record and deletes its blocks', async () => {
  const old = await createDidIdentity()
  shareAsBlocks(old)
  expect(await loadDid()).toBe(old.did)
  expect(saved()).toBe(old.did)
  expect(pointer()).toBe(sharedIdentityKvPointer)
  expect(blocks.size).toBe(0)
  expect(await loadDid()).toBe(old.did)
})

it.each(['written', 'read back'])('keeps the DID, blocks and pointer when the copy cannot be %s', async reason => {
  const old = await createDidIdentity()
  shareAsBlocks(old)
  if (reason === 'written') mist.storage_kv_set.mockRejectedValueOnce(new Error('quota'))
  else mist.storage_kv_get.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
  expect(await loadDid()).toBe(old.did)
  expect(pointer()).toBe(root)
  expect(blocks.size).toBe(2)
  // The next start completes the move.
  expect(await loadDid()).toBe(old.did)
  expect(pointer()).toBe(sharedIdentityKvPointer)
  expect(blocks.size).toBe(0)
})

it('tries the deletion again when a block could not be deleted', async () => {
  const old = await createDidIdentity()
  shareAsBlocks(old)
  removeError = 'NoModificationAllowedError'
  expect(await loadDid()).toBe(old.did)
  expect(pointer()).toBe(root)
  removeError = undefined
  expect(await loadDid()).toBe(old.did)
  expect(pointer()).toBe(sharedIdentityKvPointer)
  expect(blocks.size).toBe(0)
})

it.each([mirrorKey, 'tc-linkai-did-identity-v1'])('keeps the DID of %s when the blocks are gone', async key => {
  const old = await createDidIdentity()
  local.set(SHARED_IDENTITY_CID_KEY, root)
  local.set(key, JSON.stringify(old))
  expect(await loadDid()).toBe(old.did)
  expect(saved()).toBe(old.did)
  expect(pointer()).toBe(sharedIdentityKvPointer)
})

it('keeps the moved record when an older app shares another DID as blocks', async () => {
  const did = await loadDid()
  shareAsBlocks(await createDidIdentity())
  expect(await loadDid()).toBe(did)
  expect(saved()).toBe(did)
  expect(pointer()).toBe(sharedIdentityKvPointer)
  expect(blocks.size).toBe(0)
})

it('finds the moved record without a pointer', async () => {
  const did = await loadDid()
  local.clear()
  expect(await loadDid()).toBe(did)
  expect(pointer()).toBe(sharedIdentityKvPointer)
})

it.each(['read back', 'pointed to', 'copied'])('keeps the only record, without a pointer or a copy, when it cannot be %s', async reason => {
  const shared = await createDidIdentity()
  const record = bytesOf(shared)
  kv.set(sharedIdentityKvKey, record)
  if (reason === 'read back') mist.storage_kv_get.mockResolvedValueOnce(record).mockRejectedValueOnce(new Error('busy'))
  const setItem = vi.spyOn(localStorage, 'setItem')
  const blocked = { 'pointed to': SHARED_IDENTITY_CID_KEY, copied: mirrorKey }[reason]
  if (blocked) setItem.mockImplementation((key, value) => {
    if (key === blocked) throw new DOMException('full', 'QuotaExceededError')
    local.set(key, value)
  })

  expect(await loadDid()).toBe(shared.did)
  expect(kv.get(sharedIdentityKvKey)).toBe(record)
  expect(mist.storage_kv_set).not.toHaveBeenCalled()
  expect(pointer()).toBe(reason === 'copied' ? sharedIdentityKvPointer : undefined)
  expect(mirror()).toBe(reason === 'copied' ? undefined : shared.did)
  // The next start repairs what is missing.
  setItem.mockRestore()
  expect(await loadDid()).toBe(shared.did)
  expect(pointer()).toBe(sharedIdentityKvPointer)
  expect(mirror()).toBe(shared.did)
  expect(mist.storage_kv_set).not.toHaveBeenCalled()
})

it.each(['fails', 'returns a damaged record'])('changes nothing when reading the shared record %s', async reason => {
  const shared = await createDidIdentity()
  const known = await createDidIdentity()
  kv.set(sharedIdentityKvKey, reason === 'fails' ? bytesOf(shared) : encoder.encode('{'))
  local.set(SHARED_IDENTITY_CID_KEY, sharedIdentityKvPointer)
  if (reason === 'fails') mist.storage_kv_get.mockRejectedValue(new Error('busy'))

  await expect(loadIdentity()).rejects.toThrow('identityUnreadable')
  expect(local.has(mirrorKey)).toBe(false)
  local.set(mirrorKey, JSON.stringify(known))
  expect(await loadDid()).toBe(known.did)
  expect(mist.storage_kv_set).not.toHaveBeenCalled()
  expect(pointer()).toBe(sharedIdentityKvPointer)
})

it('changes nothing when the blocks exist but cannot be read', async () => {
  shareAsBlocks(await createDidIdentity())
  blockError = 'NotReadableError'
  await expect(loadIdentity()).rejects.toThrow('identityUnreadable')
  expect(pointer()).toBe(root)
  expect(blocks.size).toBe(2)
  expect(kv.size + Number(local.has(mirrorKey))).toBe(0)
})

it.each([root, sharedIdentityKvPointer])('creates no DID when %s leads nowhere and no copy is left', async value => {
  local.set(SHARED_IDENTITY_CID_KEY, value)
  await expect(loadIdentity()).rejects.toThrow('identityUnreadable')
  expect([...local]).toEqual([[SHARED_IDENTITY_CID_KEY, value]])
  expect(kv.size).toBe(0)
})

it('creates no DID when the node cannot start', async () => {
  ensureNode.mockRejectedValue(new Error('offline'))
  await expect(loadIdentity()).rejects.toThrow('identityUnreadable')
  expect(local.size + kv.size).toBe(0)
})

it('follows a DID that replaced the shared one', async () => {
  const before = await loadDid()
  const next = await createDidIdentity()
  kv.set(sharedIdentityKvKey, bytesOf(next))
  expect(next.did).not.toBe(before)
  expect(await loadDid()).toBe(next.did)
  expect(mirror()).toBe(next.did)
})
