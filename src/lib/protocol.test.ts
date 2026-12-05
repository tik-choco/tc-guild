import { createDidIdentity, didSignerFromIdentity } from '@tik-choco/mistseed/identity/core'
import { verifyAgreement } from '@tik-choco/mistsign/agreement'
import { beforeAll, describe, expect, it } from 'vitest'
import type { DidSigner } from '@tik-choco/mistsign/agreement'
import type { ListedOffer, OfferInput } from './offers'
import { listed, offerKey, readOffer, supersedesOffer, writeOffer } from './offers'
import {
  agreementPurpose, decideRental, makePrivateBody, makeRental, readRental, receiveRental, receiveRoom,
} from './rentals'
import { makePacket, makeProof, newChannelKey, openPacket, readPrivate, readProof } from './privateChannel'
import { decodeFrame, encodeFrame, encoder, sign } from './wire'

const memorySigner = async () => didSignerFromIdentity(await createDidIdentity())
const input: OfferInput = {
  title: 'モデルの試用',
  description: '自然言語モデルを試用',
  models: [{ name: 'qa-model', description: 'text' }],
  terms: { durationDays: 7, dailyLimit: 30, notes: '試用のみ' },
  tags: ['chat'],
  lang: 'ja',
}
let provider: DidSigner
let consumer: DidSigner
let stranger: DidSigner
let offer: ListedOffer
beforeAll(async () => {
  ;[provider, consumer, stranger] = await Promise.all([memorySigner(), memorySigner(), memorySigner()])
  const record = await writeOffer(provider, input, 'Provider QA')
  if (!listed(record)) throw new Error('Expected live offer')
  offer = record
})

describe('signed catalog', () => {
  it('round-trips a listing and rejects changed or wrongly signed fields', async () => {
    expect(await readOffer(decodeFrame(encodeFrame(offer)))).toEqual(offer)
    expect(await readOffer({ ...offer, payload: { ...offer.payload, title: 'Modified' } })).toBeUndefined()
    expect(await readOffer(await sign(stranger, 'offer', offer.payload))).toBeUndefined()
    expect(await readOffer(await sign(provider, 'offer', { ...offer.payload, roomId: 'private-qa' }))).toBeUndefined()
  })

  it('allows only the owner to edit or remove and keeps a tombstone after replay', async () => {
    await expect(writeOffer(stranger, input, '', offer)).rejects.toThrow('notOwner')
    await expect(writeOffer(stranger, undefined, '', offer)).rejects.toThrow('notOwner')
    const updated = await writeOffer(provider, { ...input, title: 'Updated' }, '', offer)
    const deleted = await writeOffer(provider, undefined, '', offer)
    expect(supersedesOffer(updated, offer)).toBe(true)
    expect(supersedesOffer(deleted, updated)).toBe(true)
    expect(supersedesOffer(updated, deleted)).toBe(false)
    const foreign = await sign(stranger, 'offer', { ...offer.payload, providerDid: stranger.did })
    expect(await readOffer(foreign)).toBeDefined()
    expect(offerKey(foreign.payload)).not.toEqual(offerKey(offer.payload))
    expect(supersedesOffer(foreign, offer)).toBe(false)
  })
})

describe('rental agreement', () => {
  it('takes two in-memory signatures to form and receive the private room', async () => {
    const request = await makeRental(offer, consumer)
    const proposal = makePrivateBody(request, consumer.did)
    expect(proposal.to).toBe(provider.did)
    const inbox = await receiveRental(proposal.message, consumer.did, provider.did)
    expect(inbox?.status).toBe('pending')
    expect(inbox?.bundle.decisions).toHaveLength(1)
    if (!inbox) throw new Error('Missing request')
    const formed = await decideRental(inbox, 'accept', provider)
    const response = makePrivateBody(formed, provider.did)
    expect(response.to).toBe(consumer.did)
    const updated = await receiveRental(response.message, provider.did, consumer.did, request)
    expect(updated?.status).toBe('formed')
    expect(updated?.bundle.decisions).toHaveLength(2)
    expect(await verifyAgreement(formed.bundle, {
      expectedAgreementId: request.context.id,
      expectedParties: [{ did: provider.did, role: 'provider' }, { did: consumer.did, role: 'consumer' }],
      allowedPurposes: [agreementPurpose],
    })).toMatchObject({ status: 'formed', contentStatus: 'verified' })
    const delivery = { kind: 'room', id: request.context.id, roomId: 'private-qa' }
    expect(receiveRoom(delivery, provider.did, consumer.did, request)).toBeUndefined()
    expect(receiveRoom(delivery, provider.did, stranger.did, updated)).toBeUndefined()
    expect(receiveRoom(delivery, stranger.did, consumer.did, updated)).toBeUndefined()
    expect(receiveRoom(delivery, provider.did, consumer.did, updated)).toBe('private-qa')
  })

  it('verifies reject and rejects forged, tampered or unrelated approvals', async () => {
    const request = await makeRental(offer, consumer)
    await expect(makeRental(offer, provider)).rejects.toThrow('invalidRental')
    await expect(decideRental(request, 'reject', stranger)).rejects.toThrow('invalidRental')
    const rejection = await decideRental(request, 'reject', provider)
    const response = makePrivateBody(rejection, provider.did).message
    expect(await receiveRental(response, provider.did, consumer.did, request)).toMatchObject({ status: 'rejected' })
    expect(await receiveRental(response, stranger.did, consumer.did, request)).toBeUndefined()
    expect(await receiveRental(response, provider.did, stranger.did, request)).toBeUndefined()
    const modified = structuredClone(rejection.bundle)
    modified.decisions = modified.decisions.map(decision => ({ ...decision, decision: 'accept' }))
    expect(await receiveRental({ ...response, bundle: modified }, provider.did, consumer.did, request)).toBeUndefined()
    const modifiedOffer = structuredClone(rejection.bundle)
    modifiedOffer.proposal.subjects[0].inlineBase64 = btoa('tampered')
    expect(await receiveRental({ ...response, bundle: modifiedOffer }, provider.did, consumer.did, request)).toBeUndefined()
    expect(await readRental(rejection.bundle, { ...request.context, id: 'sha256:' + '0'.repeat(64) })).toBeUndefined()
    expect(await receiveRental(response, provider.did, consumer.did)).toBeUndefined()
  })
})

describe('authenticated private wire', () => {
  it('rejects addresses and signatures that do not match the channel', async () => {
    const envelope = await sign(provider, 'private', { to: consumer.did, message: { kind: 'room', roomId: 'private-qa' } })
    expect(await readPrivate(decodeFrame(encodeFrame(envelope)), provider.did, consumer.did)).toEqual(envelope.payload.message)
    expect(await readPrivate(envelope, provider.did, stranger.did)).toBeUndefined()
    expect(await readPrivate(envelope, stranger.did, consumer.did)).toBeUndefined()
    expect(await readPrivate({ ...envelope, payload: { ...envelope.payload, to: stranger.did } }, provider.did, stranger.did)).toBeUndefined()
    expect(decodeFrame(encoder.encode('{"kind":"offer","kind":"private"}'))).toBeUndefined()
  })

  it('uses signed session challenges and encrypts payloads for the matching session', async () => {
    const [a, b, c] = await Promise.all([newChannelKey(), newChannelKey(), newChannelKey()])
    const forward = { sender: crypto.randomUUID(), recipient: crypto.randomUUID() }
    const reverse = { sender: forward.recipient, recipient: forward.sender }
    const [aNonce, bNonce] = [crypto.randomUUID(), crypto.randomUUID()]
    const toConsumer = await makeProof(provider, forward, bNonce, a.publicKey)
    const toProvider = await makeProof(consumer, reverse, aNonce, b.publicKey)
    expect(await readProof(toConsumer, forward, aNonce, b.privateKey)).toBeUndefined()
    expect(await readProof(toConsumer, reverse, bNonce, b.privateKey)).toBeUndefined()
    const fromProvider = await readProof(toConsumer, forward, bNonce, b.privateKey)
    const fromConsumer = await readProof(toProvider, reverse, aNonce, a.privateKey)
    const wrongKey = await readProof(toConsumer, forward, bNonce, c.privateKey)
    if (!fromProvider || !fromConsumer || !wrongKey) throw new Error('Missing session key')
    expect(fromProvider.did).toBe(provider.did)
    expect(fromConsumer.did).toBe(consumer.did)
    const message = { kind: 'room', roomId: 'private-qa' }
    const packet = await makePacket(fromConsumer.key, forward, provider, consumer.did, message)
    expect(JSON.stringify(packet)).not.toContain('private-qa')
    expect(await openPacket(packet, fromProvider.key, forward, provider.did, consumer.did)).toEqual(message)
    expect(await openPacket(packet, wrongKey.key, forward, provider.did, consumer.did)).toBeUndefined()
    expect(await openPacket(packet, fromProvider.key, reverse, provider.did, consumer.did)).toBeUndefined()
    const damaged = { ...packet, data: (packet.data.startsWith('A') ? 'B' : 'A') + packet.data.slice(1) }
    expect(await openPacket(damaged, fromProvider.key, forward, provider.did, consumer.did)).toBeUndefined()
  })
})
