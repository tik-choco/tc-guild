import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto'
import { createNonceCache, signEnvelope } from '@tik-choco/mistseed/envelope'
import { expect, it, vi } from 'vitest'
import legacy from './legacyRental.fixture.json'
import { makePacket, makeProof, newChannelKey, readPrivate, readProof } from './privateChannel'
import { readContext, readRental, receiveRoom } from './rentals'
import { makeSigner } from './testkit'
import { encodeFrame } from './wire'

it('reads a directly signed rental, its offer snapshot and a private v1 room notice', async ({ onTestFinished }) => {
  // Frozen dummy data from the pre-pairing format. Neither party uses delegation.
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => { vi.useRealTimers() })
  vi.setSystemTime(new Date('2026-12-27T00:00:00Z'))
  const context = readContext(legacy.context)
  if (!context) throw new Error('Missing legacy context')
  const { provider, consumer, id } = legacy.context
  expect(context).toEqual({ ...legacy.context, consumerLeaf: consumer })
  const rental = await readRental(legacy.bundle, context)
  expect(rental).toMatchObject({ status: 'formed', offer: { fromId: provider, body: { title: 'dummy offer' } } })
  const message = await readPrivate(legacy.room, provider, consumer)
  expect(message).toEqual({ kind: 'room', id, roomId: 'dummy-room' })
  expect(receiveRoom(message, provider, consumer, rental)).toBe('dummy-room')
})

it('exchanges P-256 proofs and sends a packet readable with the v1 channel parameters', async () => {
  // Model the other endpoint locally, independently of the Guild key derivation and packet reader.
  const [local, remote] = await Promise.all([makeSigner(), makeSigner()])
  const localKeys = await newChannelKey()
  const remoteKeys = createECDH('prime256v1')
  const remotePublic = remoteKeys.generateKeys()
  const sender = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const recipient = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const challenge = crypto.randomUUID()
  const proof = await makeProof(local, { sender, recipient }, challenge, localKeys.publicKey)
  const raw = Buffer.from(await crypto.subtle.exportKey('raw', localKeys.publicKey))
  expect(raw.length).toBe(65)
  expect(raw[0]).toBe(4)
  expect(proof).toMatchObject({
    v: 2, kind: 'peer', type: 'tc-guild:channel-proof', roomId: 'tc-guild-v1',
    peerId: sender, toPeerId: recipient, fromId: local.did,
  })
  expect(proof.body).toEqual({ challenge, key: raw.toString('base64') })

  const replyChallenge = crypto.randomUUID()
  const reply = await signEnvelope(remote, {
    kind: 'peer', type: 'tc-guild:channel-proof', roomId: 'tc-guild-v1',
    peerId: recipient, toPeerId: sender,
    body: { challenge: replyChallenge, key: remotePublic.toString('base64') },
  })
  const session = await readProof(encodeFrame(reply), { sender: recipient, recipient: sender },
    replyChallenge, localKeys.privateKey, createNonceCache())
  if (!session) throw new Error('Missing v1 session')
  expect(session.did).toBe(remote.did)
  const message = { kind: 'room', roomId: 'dummy-room' }
  const packet = await makePacket(session.key, { sender, recipient }, local, remote.did, message)
  expect(packet.kind).toBe('packet')
  const iv = Buffer.from(packet.iv, 'base64')
  expect(iv.length).toBe(12)
  // HKDF uses sorted IDs. The authenticated packet context preserves the sending direction.
  const key = hkdfSync('sha256', remoteKeys.computeSecret(raw), 'tc-guild:channel:v1', recipient + '/' + sender, 32)
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key), iv)
  decipher.setAAD(Buffer.from('tc-guild:private:v1/' + sender + '/' + recipient))
  const data = Buffer.from(packet.data, 'base64')
  decipher.setAuthTag(data.subarray(-16))
  const plain = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()])
  expect(await readPrivate(JSON.parse(plain.toString()), local.did, remote.did)).toEqual(message)
})
