import { createECDH, createHash, createHmac, hkdfSync } from 'node:crypto'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { canonicalJson, createNonceCache, PEER_ENVELOPE_MAX_BYTES, signEnvelope } from '@tik-choco/mistseed/envelope'
import { expect, it, vi } from 'vitest'
import { acceptHybrid, makeHybridOffer, newHybridKeys, readAccept, signAccept } from './hybridChannel'
import { hybridSuite } from './hybridOffer'
import { openHybridPeers } from './hybridPeers'
import { readProof as readLegacyProof } from './legacyChannel.fixture/privateChannel'
import { makePacket, makeProof, newChannelKey, openPacket, readProof } from './privateChannel'
import { makeSigner, pairedSigner } from './testkit'
import { encodeFrame } from './wire'

const offering = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const accepting = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const toOffering = { sender: accepting, recipient: offering }
const toAccepting = { sender: offering, recipient: accepting }

it('derives the documented key, checked with a separate implementation of the accepting side', async () => {
  const [local, remote] = await Promise.all([makeSigner(), makeSigner()])
  const keys = await newHybridKeys()
  const nonce = crypto.randomUUID()
  const acceptNonce = crypto.randomUUID()
  const publicKey = Buffer.from(await crypto.subtle.exportKey('raw', keys.ecdh.publicKey))
  const ecdh = createECDH('prime256v1')
  const acceptKey = ecdh.generateKeys().toString('base64')
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(keys.kem.publicKey)
  const ciphertext = Buffer.from(cipherText).toString('base64')
  const hash = createHash('sha256').update(canonicalJson({
    version: 2, suite: 'p256-mlkem768', room: 'tc-guild-v1',
    offering: { peer: offering, did: local.did }, accepting: { peer: accepting, did: remote.did },
    nonce, publicKey: publicKey.toString('base64'), kem: Buffer.from(keys.kem.publicKey).toString('base64'),
    acceptNonce, acceptKey, ciphertext,
  })).digest('base64')
  const derive = (secret: Uint8Array, use: string) =>
    Buffer.from(hkdfSync('sha256', secret, 'tc-guild:channel:v2', 'p256-mlkem768/' + use + '/' + hash, 32))
  const both = Buffer.concat([sharedSecret, ecdh.computeSecret(publicKey)])
  const answer = (secret: Uint8Array) => signEnvelope(remote, {
    kind: 'peer', type: 'tc-guild:channel-accept', roomId: 'tc-guild-v1', peerId: accepting, toPeerId: offering,
    body: {
      version: 2, suite: 'p256-mlkem768', challenge: nonce, nonce: acceptNonce, key: acceptKey, ciphertext,
      confirm: createHmac('sha256', derive(secret, 'confirm')).update(hash).digest('base64'),
    },
  })
  const nonces = createNonceCache()
  const read = async (value: object, challenge = nonce) =>
    readAccept(encodeFrame(value), toOffering, challenge, keys, local.did, nonces)
  // Knowing only one of the two secrets is not enough.
  for (const known of [0, 32]) {
    const partial = Buffer.alloc(64)
    both.copy(partial, known, known, known + 32)
    expect(await read(await answer(partial))).toBeUndefined()
  }
  const accept = await answer(both)
  expect(await read(accept, crypto.randomUUID())).toBeUndefined()
  const session = await read(accept)
  if (!session) throw new Error('Missing session')
  expect(session.did).toBe(remote.did)
  expect(await read(accept)).toBeUndefined() // A replay.

  const key = await crypto.subtle.importKey('raw', derive(both, 'packet'), 'AES-GCM', false, ['encrypt', 'decrypt'])
  const packet = await makePacket(session.key, toAccepting, local, remote.did, { kind: 'room' }, hybridSuite)
  expect(await openPacket(packet, key, toAccepting, local.did, remote.did, hybridSuite)).toEqual({ kind: 'room' })
  // The packets name the suite in their authenticated data.
  expect(await openPacket(packet, key, toAccepting, local.did, remote.did)).toBeUndefined()
})

it('keeps signed messages with a delegation in one frame, and older readers accept the proof', async () => {
  const [{ leaf, delegation }, remote, keys, remoteKeys] = await Promise.all([
    pairedSigner(), makeSigner(), newHybridKeys(), newHybridKeys()])
  const challenge = crypto.randomUUID()
  const offer = makeHybridOffer(keys, crypto.randomUUID())
  const proof = encodeFrame(await makeProof(leaf, toAccepting, challenge, keys.ecdh.publicKey, delegation, offer))
  expect(proof.length).toBeLessThan(PEER_ENVELOPE_MAX_BYTES)
  const old = await newChannelKey()
  expect(await readLegacyProof(proof, toAccepting, challenge, old.privateKey, createNonceCache())).toMatchObject({ did: leaf.did })
  const current = await readProof(proof, toAccepting, challenge, old.privateKey, createNonceCache())
  expect(current).toMatchObject({ did: leaf.did, hybrid: offer })
  if (!current) throw new Error('Missing proof')
  const next = await acceptHybrid(toAccepting, { did: leaf.did, publicKey: current.publicKey, offer }, remoteKeys, remote.did, challenge)
  if (!next) throw new Error('Missing agreement')
  expect(encodeFrame(await signAccept(leaf, toOffering, next.agreement, delegation)).length).toBeLessThan(PEER_ENVELOPE_MAX_BYTES)
})

it('keeps every hybrid peer when tabs that do not see each other\'s writes add at the same time', () => {
  const values = new Map<string, string>()
  // Browsers may show another tab's write late. Here a tab sees only its own writes until it is reopened.
  const openTab = () => {
    const view = new Map(values)
    return openHybridPeers({
      getItem: key => view.get(key) ?? null,
      setItem(key, value) { view.set(key, value); values.set(key, value) },
    }, 'pins:')
  }
  const dids = Array.from({ length: 300 }, (_, index) => 'did:key:dummy-' + index)
  const tabs = [openTab(), openTab(), openTab()]
  dids.forEach((did, index) => tabs[index % 3].add(did))
  const reopened = openTab()
  expect(dids.filter(did => !reopened.has(did))).toEqual([])
  expect(reopened.has('did:key:dummy-unknown')).toBe(false)
})

it('reads the earlier list without changing it, and retries a failed write', () => {
  const many = Array.from({ length: 5000 }, (_, index) => 'did:key:dummy-' + index)
  const list = JSON.stringify({ version: 1, suite: hybridSuite, peers: many })
  const values = new Map([['pins:hybrid-peers', list]])
  const setItem = vi.fn((key: string, value: string) => { values.set(key, value) })
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem }
  const peers = openHybridPeers(storage, 'pins:')
  expect(many.every(did => peers.has(did))).toBe(true)
  peers.add(many[0])
  expect(setItem).not.toHaveBeenCalled()

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  setItem.mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError') })
  peers.add('did:key:dummy-new')
  expect(warn).toHaveBeenCalledOnce()
  warn.mockRestore()
  expect(peers.has('did:key:dummy-new')).toBe(true)
  expect(openHybridPeers(storage, 'pins:').has('did:key:dummy-new')).toBe(false)
  peers.add('did:key:dummy-new')
  peers.add('did:key:dummy-new')
  expect(setItem).toHaveBeenCalledTimes(2)
  expect(openHybridPeers(storage, 'pins:').has('did:key:dummy-new')).toBe(true)
  expect(values.get('pins:hybrid-peers')).toBe(list)

  // A list from a version that this one does not know is ignored, and new entries still work.
  const newer = JSON.stringify({ version: 2, future: true })
  values.set('pins:hybrid-peers', newer)
  const other = openHybridPeers(storage, 'pins:')
  expect([other.has(many[0]), other.has('did:key:dummy-new')]).toEqual([false, true])
  expect(values.get('pins:hybrid-peers')).toBe(newer)
})
