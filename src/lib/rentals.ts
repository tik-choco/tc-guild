import { canonicalJson, recordDigest } from '@tik-choco/mistseed/envelope'
import {
  agreementId, createBundle, createProposal, mergeBundles, signDecision, verifyAgreement, verifyDecision,
} from '@tik-choco/mistsign/agreement'
import type { Bundle, Choice, DecisionResult, DelegationV1, DidSigner, Proposal } from '@tik-choco/mistsign/agreement'
import { listed, offerLimits, readOffer } from './offers'
import type { ListedOffer } from './offers'
import { agreementHash, base64, encoder, fields, fromBase64, object, roomIdValid, validDid } from './wire'

export const rentalPurpose = 'tc-guild/rental-v1'
// mistsign v1 requires a reverse-DNS namespace plus a colon.
export const agreementPurpose = 'com.tik-choco.tc-guild:rental-v1'

// `consumer` is the contracting party: the consumer's mistl (root) DID. `consumerLeaf` is the browser key that
// signs for it and that the private channel talks to. A legacy unpaired agreement has the same DID in both.
export type RentalContext = { id: string; provider: string; consumer: string; consumerLeaf: string }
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
    // The consumer signs through a delegation from its mistl. readRental pins who may sign for each party.
    directOnly: false,
    requireContent: true,
  }
}

export const isConsumer = ({ consumerLeaf }: Pick<RentalContext, 'consumerLeaf'>, did: string) => consumerLeaf === did

function activeDelegation(delegation: DelegationV1 | undefined, leaf: string, now = Date.now()) {
  return delegation && delegation.leaf === leaf && Date.parse(delegation.iat) <= now && now < Date.parse(delegation.exp)
    ? delegation : undefined
}

function terms(offer: ListedOffer, digest: string): Proposal['terms'] {
  return {
    mode: 'inline',
    mediaType: 'text/plain',
    text: canonicalJson({
      purpose: rentalPurpose,
      offerId: offer.body.id,
      offerSnapshotSha256: digest,
      ...offer.body.terms,
    }),
  }
}

export async function makeRental(offer: ListedOffer, consumer: DidSigner, delegation?: DelegationV1): Promise<Rental> {
  // The contract party is the consumer's mistl DID, because the provider's grant is keyed by it.
  const paired = activeDelegation(delegation, consumer.did)
  if (!paired) throw new Error('pairingRequired')
  const checked = await readOffer(canonicalJson(offer))
  if (!checked || !listed(checked) || checked.fromId === consumer.did || checked.fromId === paired.root) throw new Error('invalidRental')
  const bytes = encoder.encode(canonicalJson(checked))
  const sha256 = await recordDigest(checked)
  const proposal = createProposal({
    purpose: agreementPurpose,
    proposer: paired.root,
    createdAt: new Date().toISOString(),
    formation: { mode: 'all' },
    timePolicy: 'self-declared-ok',
    parties: [{ role: 'provider', did: checked.fromId }, { role: 'consumer', did: paired.root }],
    subjects: [{ id: 'offer-snapshot', sha256, size: bytes.length, mediaType: 'application/json', inlineBase64: base64(bytes) }],
    terms: terms(checked, sha256),
  })
  const context = { id: agreementId(proposal), provider: checked.fromId, consumer: paired.root, consumerLeaf: consumer.did }
  const decision = await signDecision(proposal, 'accept', consumer, { delegation: paired })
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
      || result.decisions.some(decision => !decision.eligible || !signedAsExpected(decision, context))) return
    const offer = await readOffer(fromBase64(subject.inlineBase64))
    if (!offer || !listed(offer) || offer.fromId !== context.provider || await recordDigest(offer) !== subject.sha256
      || canonicalJson(terms(offer, subject.sha256)) !== canonicalJson(bundle.proposal.terms)) return
    return { context, offer, bundle, status: result.status }
  } catch { /* Invalid bundles leave the local agreement unchanged. */ }
}

// The provider signs directly. The consumer signs with the leaf key named in the context, delegated from its root.
function signedAsExpected(decision: DecisionResult, context: RentalContext) {
  if (decision.party === context.consumer) {
    const paired = context.consumerLeaf !== context.consumer
    return decision.decision === 'accept' && decision.fromId === context.consumerLeaf
      && (paired ? decision.delegation?.valid === true && decision.delegation.root === context.consumer : !decision.delegation)
  }
  return decision.decision !== 'withdraw' && decision.fromId === context.provider && !decision.delegation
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
  // Records saved before pairing was required have no consumerLeaf: the consumer signed directly.
  if (!fields(value, 'id', 'provider', 'consumer') && !fields(value, 'id', 'provider', 'consumer', 'consumerLeaf')) return
  const consumerLeaf = Object.hasOwn(value, 'consumerLeaf') ? value.consumerLeaf : value.consumer
  if (!agreementHash(value.id) || !validDid(value.provider) || !validDid(value.consumer) || !validDid(consumerLeaf)
    || value.provider === value.consumer || value.provider === consumerLeaf) return
  return { id: value.id, provider: value.provider, consumer: value.consumer, consumerLeaf }
}

export function makePrivateBody(rental: Rental, from: string) {
  const { context, bundle } = rental
  return {
    to: from === context.provider ? context.consumerLeaf : context.provider,
    message: { kind: from === context.provider ? 'response' as const : 'request' as const, id: context.id, bundle },
  }
}

export async function receiveRental(
  message: unknown, from: string, self: string, previous?: Rental,
): Promise<Rental | undefined> {
  if (!fields(message, 'kind', 'id', 'bundle') || !agreementHash(message.id) || !object(message.bundle)) return
  if (message.kind === 'request') {
    const proposal = message.bundle.proposal
    const consumer = object(proposal) ? proposal.proposer : undefined
    if (!validDid(consumer)) return
    const result = await readRental(message.bundle, { id: message.id, provider: self, consumer, consumerLeaf: from })
    return result?.status === 'pending' ? result : undefined
  }
  if (message.kind !== 'response' || !previous || from !== previous.context.provider
    || self !== previous.context.consumerLeaf || message.id !== previous.context.id) return
  const result = await readRental(message.bundle, previous.context)
  if (!result || result.status === 'pending') return
  return combineRentals(previous, result)
}

export function receiveRoom(message: unknown, from: string, self: string, rental?: Rental) {
  if (!fields(message, 'kind', 'id', 'roomId') || message.kind !== 'room' || !rental || rental.status !== 'formed'
    || rental.context.id !== message.id || rental.context.provider !== from || rental.context.consumerLeaf !== self
    || !roomIdValid(message.roomId)) return
  return message.roomId
}
