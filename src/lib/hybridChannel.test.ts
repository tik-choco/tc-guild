import { createECDH, createHash, createHmac, hkdfSync } from 'node:crypto'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { canonicalJson, createNonceCache, PEER_ENVELOPE_MAX_BYTES, signEnvelope } from '@tik-choco/mistseed/envelope'
import { expect, it, vi } from 'vitest'
import { acceptHybrid, makeHybridOffer, newHybridKeys, readAccept, signAccept } from './hybridChannel'
import { hybridSuite } from './hybridOffer'
import { hybridPeerLimit, openHybridPeers } from './hybridPeers'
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

it('remembers hybrid peers without exceeding the limit or replacing a record it cannot read', async () => {
  const dids = await Promise.all([1, 2, 3].map(async () => (await makeSigner()).did))
  const values = new Map<string, string>()
  const setItem = vi.fn((key: string, value: string) => { values.set(key, value) })
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem }
  const stored = () => JSON.parse(values.get('pins') ?? '{}').peers as string[]
  const peers = openHybridPeers(storage, 'pins')
  expect(peers.has(dids[0])).toBe(false)
  peers.add(dids[0])
  peers.add(dids[0])
  expect(setItem).toHaveBeenCalledOnce()
  expect(openHybridPeers(storage, 'pins').has(dids[0])).toBe(true)

  values.set('pins', JSON.stringify({ version: 1, suite: hybridSuite, peers: [dids[0], ...Array(hybridPeerLimit - 1).fill(dids[1])] }))
  openHybridPeers(storage, 'pins').add(dids[0]) // Confirmed again, so it is no longer the oldest.
  openHybridPeers(storage, 'pins').add(dids[2])
  expect(stored()).toHaveLength(hybridPeerLimit)
  expect(stored().slice(-2)).toEqual([dids[0], dids[2]])

  const newer = JSON.stringify({ version: 2, future: true })
  values.set('pins', newer)
  const session = openHybridPeers(storage, 'pins')
  session.add(dids[0])
  expect(session.has(dids[0])).toBe(true)
  expect(values.get('pins')).toBe(newer)
})
