import { canonicalJson } from '@tik-choco/mistsign'
import {
  agreementId, createBundle, createProposal, mergeBundles, signDecision, verifyAgreement, verifyDecision,
} from '@tik-choco/mistsign/agreement'
import type { Bundle, Choice, DidSigner, Proposal } from '@tik-choco/mistsign/agreement'
import { listed, offerLimits, readOffer } from './offers'
import type { ListedOffer } from './offers'
import { agreementHash, base64, decodeFrame, encoder, fields, fromBase64, object, roomIdValid, validDid } from './wire'

export const rentalPurpose = 'tc-guild/rental-v1'
// mistsign v1 requires a reverse-DNS namespace plus a colon.
export const agreementPurpose = 'com.tik-choco.tc-guild:rental-v1'

export type RentalContext = { id: string; provider: string; consumer: string }
export type Rental = {
  context: RentalContext
  offer: ListedOffer
  bundle: Bundle
  status: 'pending' | 'formed' | 'rejected'
}

function policy({ id, provider, consumer }: RentalContext) {
  return {
    expectedAgreementId: id,
    expectedParties: [{ did: provider, role: 'provider' }, { did: consumer, role: 'consumer' }],
    allowedPurposes: [agreementPurpose],
    directOnly: true,
    requireContent: true,
  }
}

function terms(offer: ListedOffer, digest: string): Proposal['terms'] {
  return {
    mode: 'inline',
    mediaType: 'text/plain',
    text: canonicalJson({
      purpose: rentalPurpose,
      offerId: offer.payload.id,
      offerSnapshotSha256: digest,
      ...offer.payload.terms,
    }),
  }
}

export async function makeRental(offer: ListedOffer, consumer: DidSigner): Promise<Rental> {
  const checked = await readOffer(offer)
  if (!checked || !listed(checked) || checked.from === consumer.did) throw new Error('invalidRental')
  const bytes = encoder.encode(canonicalJson(checked))
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  const proposal = createProposal({
    purpose: agreementPurpose,
    proposer: consumer.did,
    createdAt: new Date().toISOString(),
    formation: { mode: 'all' },
    timePolicy: 'self-declared-ok',
    parties: [{ role: 'provider', did: checked.from }, { role: 'consumer', did: consumer.did }],
    subjects: [{ id: 'offer-snapshot', sha256, size: bytes.length, mediaType: 'application/json', inlineBase64: base64(bytes) }],
    terms: terms(checked, sha256),
  })
  const context = { id: agreementId(proposal), provider: checked.from, consumer: consumer.did }
  const decision = await signDecision(proposal, 'accept', consumer)
  const rental = await readRental(await createBundle(proposal, [decision]), context)
  if (!rental || rental.status !== 'pending') throw new Error('invalidRental')
  return rental
}

export async function readRental(value: unknown, context: RentalContext): Promise<Rental | undefined> {
  const bundleFields = ['type', 'v', 'agreementId', 'proposal', 'decisions']
  const attachments = ['contents', 'proofs', 'timestamps', 'revocations']
  if (!fields(value, ...bundleFields) && !fields(value, ...bundleFields, ...attachments)) return
  if (attachments.some(key => Object.hasOwn(value, key)
    && (!Array.isArray(value[key]) || value[key].length !== 0)) || value.agreementId !== context.id
    || !fields(value.proposal, 'type', 'v', 'nonce', 'purpose', 'proposer', 'createdAt', 'formation', 'timePolicy', 'parties', 'subjects', 'terms')
    || value.proposal.proposer !== context.consumer || value.proposal.timePolicy !== 'self-declared-ok'
    || !fields(value.proposal.formation, 'mode') || value.proposal.formation.mode !== 'all'
    || !Array.isArray(value.proposal.subjects) || value.proposal.subjects.length !== 1
    || !Array.isArray(value.decisions) || value.decisions.length < 1 || value.decisions.length > 8) return
  const [subject] = value.proposal.subjects
  if (!fields(subject, 'id', 'sha256', 'size', 'mediaType', 'inlineBase64')
    || subject.id !== 'offer-snapshot' || subject.mediaType !== 'application/json' || typeof subject.sha256 !== 'string'
    || typeof subject.inlineBase64 !== 'string' || subject.inlineBase64.length > Math.ceil(offerLimits.bytes / 3) * 4) return
  try {
    const bundle = value as unknown as Bundle
    const result = await verifyAgreement(bundle, policy(context))
    if (result.status !== 'pending' && result.status !== 'formed' && result.status !== 'rejected') return
    if (result.parties.find(party => party.role === 'consumer')?.vote !== 'accepted'
      || result.decisions.some(decision => !decision.eligible
        || (decision.party === context.consumer ? decision.decision !== 'accept' : decision.decision === 'withdraw'))) return
    const offer = await readOffer(decodeFrame(fromBase64(subject.inlineBase64)))
    if (!offer || !listed(offer) || offer.from !== context.provider
      || canonicalJson(terms(offer, subject.sha256)) !== canonicalJson(bundle.proposal.terms)) return
    return { context, offer, bundle, status: result.status }
  } catch { /* Invalid bundles leave the local agreement unchanged. */ }
}

export async function decideRental(rental: Rental, choice: Extract<Choice, 'accept' | 'reject'>, provider: DidSigner) {
  if (rental.status !== 'pending' || rental.context.provider !== provider.did) throw new Error('invalidRental')
  const decision = await signDecision(rental.bundle.proposal, choice, provider)
  const result = await verifyDecision(rental.bundle.proposal, decision, policy(rental.context))
  if (!result.eligible) throw new Error('invalidRental')
  const addition = await createBundle(rental.bundle.proposal, [decision])
  const updated = await combineRentals(rental, { ...rental, bundle: addition })
  if (!updated || updated.status !== (choice === 'accept' ? 'formed' : 'rejected')) throw new Error('invalidRental')
  return updated
}

export async function combineRentals(previous: Rental, incoming: Rental) {
  try {
    return await readRental(await mergeBundles([previous.bundle, incoming.bundle]), previous.context)
  } catch { return undefined }
}

export function readContext(value: unknown): RentalContext | undefined {
  if (!fields(value, 'id', 'provider', 'consumer') || !agreementHash(value.id) || !validDid(value.provider)
    || !validDid(value.consumer) || value.provider === value.consumer) return
  return { id: value.id, provider: value.provider, consumer: value.consumer }
}

export function makePrivateBody(rental: Rental, from: string) {
  const { context, bundle } = rental
  return {
    to: from === context.provider ? context.consumer : context.provider,
    message: { kind: from === context.provider ? 'response' as const : 'request' as const, id: context.id, bundle },
  }
}

export async function receiveRental(
  message: unknown, from: string, self: string, previous?: Rental,
): Promise<Rental | undefined> {
  if (!fields(message, 'kind', 'id', 'bundle') || !agreementHash(message.id) || !object(message.bundle)) return
  if (message.kind === 'request') {
    const result = await readRental(message.bundle, { id: message.id, provider: self, consumer: from })
    return result?.status === 'pending' ? result : undefined
  }
  if (message.kind !== 'response' || !previous || from !== previous.context.provider
    || self !== previous.context.consumer || message.id !== previous.context.id) return
  const result = await readRental(message.bundle, previous.context)
  if (!result || result.status === 'pending') return
  return combineRentals(previous, result)
}

export function receiveRoom(message: unknown, from: string, self: string, rental?: Rental) {
  if (!fields(message, 'kind', 'id', 'roomId') || message.kind !== 'room' || !rental || rental.status !== 'formed'
    || rental.context.id !== message.id || rental.context.provider !== from || rental.context.consumer !== self
    || !roomIdValid(message.roomId)) return
  return message.roomId
}
