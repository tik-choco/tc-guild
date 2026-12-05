import { createNonceCache, PEER_ENVELOPE_MAX_BYTES, recordDigest, signEnvelope } from '@tik-choco/mistseed/envelope'
import { createDidIdentity, didSignerFromIdentity, signDelegation } from '@tik-choco/mistseed/identity/core'
import { verifyAgreement } from '@tik-choco/mistsign/agreement'
import { beforeAll, describe, expect, it } from 'vitest'
import type { DidSigner } from '@tik-choco/mistsign/agreement'
import type { ListedOffer, OfferInput } from './offers'
import { listed, readOffer, supersedesOffer, writeOffer } from './offers'
import {
  agreementPurpose, decideRental, makePrivateBody, makeRental, readRental, receiveRental, receiveRoom,
} from './rentals'
import { makePacket, makeProof, newChannelKey, openPacket, readPrivate, readProof, signPrivate } from './privateChannel'
import { decodeFrame, encodeFrame, encoder } from './wire'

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
  it('round-trips Envelope v2 and rejects tampered content and the wrong author', async () => {
    expect(offer).toMatchObject({ v: 2, kind: 'record', type: 'tc-guild:offer', op: 'put', rev: 1, fromId: provider.did })
    expect(await readOffer(encodeFrame(offer))).toEqual(offer)
    expect(await readOffer(encodeFrame({ ...offer, body: { ...offer.body, title: 'Modified' } }))).toBeUndefined()
    expect(await readOffer(encodeFrame(await signEnvelope(stranger, { ...offer, personId: stranger.did })))).toBeUndefined()
    expect(await readOffer(encodeFrame(await signEnvelope(provider, { ...offer, body: { ...offer.body, roomId: 'private-qa' } })))).toBeUndefined()
    const impostorDelete = await signEnvelope(stranger, {
      ...offer, personId: stranger.did, op: 'delete', rev: 2, body: { id: offer.body.id, createdAt: offer.body.createdAt, providerDid: provider.did },
    })
    expect(await readOffer(encodeFrame(impostorDelete))).toBeUndefined()
  })

  it('orders updates and keeps deletion final for the old ID', async () => {
    await expect(writeOffer(stranger, input, '', offer)).rejects.toThrow('notOwner')
    await expect(writeOffer(stranger, undefined, '', offer)).rejects.toThrow('notOwner')
    const updated = await writeOffer(provider, { ...input, title: 'Updated' }, '', offer)
    const deleted = await writeOffer(provider, undefined, '', updated)
    const concurrent = await writeOffer(provider, { ...input, title: 'Concurrent' }, '', offer, updated.ts)
    const higher = await writeOffer(provider, input, '', await writeOffer(provider, input, '', updated))
    expect(deleted).toMatchObject({ op: 'delete', rev: 3, recordId: offer.recordId })
    expect(await readOffer(encodeFrame(deleted))).toEqual(deleted)
    expect(await supersedesOffer(updated, offer)).toBe(true)
    expect(await supersedesOffer(offer, updated)).toBe(false)
    expect(await supersedesOffer(updated, concurrent)).toBe(await recordDigest(updated) > await recordDigest(concurrent))
    expect(await supersedesOffer(deleted, higher)).toBe(true)
    expect(await supersedesOffer(higher, deleted)).toBe(false)
    await expect(writeOffer(provider, input, '', deleted)).rejects.toThrow('offerUnavailable')
    const relisted = await writeOffer(provider, input, '')
    expect(relisted.recordId).not.toEqual(offer.recordId)
    expect(await supersedesOffer(relisted, deleted)).toBe(false)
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
    expect(request.bundle.proposal.subjects[0].sha256).toBe(await recordDigest(offer))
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
    const envelope = await signPrivate(provider, consumer.did, { kind: 'room', roomId: 'private-qa' })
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
    const nonces = createNonceCache()
    const delegation = await signDelegation(stranger, provider.did)
    const proof = await makeProof(provider, forward, bNonce, a.publicKey, delegation)
    const toConsumer = encodeFrame(proof)
    const toProvider = encodeFrame(await makeProof(consumer, reverse, aNonce, b.publicKey))
    expect(toConsumer.length).toBeLessThan(PEER_ENVELOPE_MAX_BYTES)
    expect(await readProof(toConsumer, forward, aNonce, b.privateKey, nonces)).toBeUndefined()
    expect(await readProof(toConsumer, reverse, bNonce, b.privateKey, nonces)).toBeUndefined()
    expect(await readProof(encodeFrame({ ...proof, body: { ...proof.body, key: 'A'.repeat(88) } }),
      forward, bNonce, b.privateKey, nonces)).toBeUndefined()
    const fromProvider = await readProof(toConsumer, forward, bNonce, b.privateKey, nonces)
    const fromConsumer = await readProof(toProvider, reverse, aNonce, a.privateKey, nonces)
    const wrongKey = await readProof(toConsumer, forward, bNonce, c.privateKey, createNonceCache())
    expect(await readProof(toConsumer, forward, bNonce, b.privateKey, nonces)).toBeUndefined()
    if (!fromProvider || !fromConsumer || !wrongKey) throw new Error('Missing session key')
    expect(fromProvider.did).toBe(provider.did)
    expect(fromProvider.delegation?.root).toBe(stranger.did)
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
