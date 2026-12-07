import { canonicalJson } from '@tik-choco/mistseed/envelope'
import type { LocalRental } from '../market'
import { validListedOfferBody } from '../offers'
import type { Offer } from '../offers'
import type { ProfileDirectory } from '../profiles'
import { validDid } from '../wire'

export type Decision = 'accept' | 'reject'

/** Everything a person needs to see before an agent can sign an agreement decision for them. */
export type Review = {
  offer: Offer
  consumer: string
  profiles: Pick<ProfileDirectory, 'find' | 'rootFor'>
  roomReady: boolean
  fingerprint: string
}

const choices: Record<string, Decision> = Object.assign(Object.create(null), {
  'request.approve': 'accept', 'request.reject': 'reject',
})

/** The tools that sign a decision, and the agreement they act on. Other tools return undefined. */
export function reviewTarget(name: string, args: { id?: unknown }) {
  const choice = choices[name]
  if (!choice) return
  return { choice, id: typeof args.id === 'string' ? args.id : '' }
}

/**
 * Reads the pending request the agent wants to decide, from the same data the manual inbox uses.
 * Returns undefined when the terms or the counterparty cannot be read, so callers can fail closed.
 */
export function readReview(id: string, choice: Decision, rentals: readonly Pick<LocalRental, 'rental'>[], me: string,
  profiles: Pick<ProfileDirectory, 'find' | 'rootFor'> | undefined, getRoom: (offerId: string) => string): Review | undefined {
  if (!profiles || !me) return
  const rental = rentals.find(entry => entry.rental.context.id === id)?.rental
  if (!rental || rental.status !== 'pending' || rental.context.provider !== me) return
  const offer = rental.offer?.body
  // Profiles are found by the browser (leaf) DID, as in the manual inbox. The contracting party is its root DID.
  const { consumerLeaf: consumer } = rental.context
  if (!validListedOfferBody(offer) || !validDid(consumer)) return
  try {
    const profile = profiles.find(consumer)
    if (!profile?.body) return
    const root = profiles.rootFor(consumer)
    const room = choice === 'accept' ? getRoom(rental.offer.recordId) : ''
    return {
      offer, consumer, roomReady: !!room,
      profiles: { find: () => profile, rootFor: () => root },
      // The verified agreement ID binds the proposal (with both parties) and its signed offer snapshot.
      fingerprint: canonicalJson([id, choice, offer, consumer, profile.body, root ?? null, room]),
    }
  } catch { return }
}

/** The person may only sign what they currently see: the review must exist and be the one they looked at. */
export function reviewMatches(current: string | undefined, seen: string | undefined) {
  return current !== undefined && seen !== undefined && current === seen
}

/** Remembers which exact review a person approved, so the tool can sign only that and only once. */
export function createApprovalGate() {
  // The MCP server uses the same signal for confirmation and execution of a single call.
  const granted = new WeakMap<AbortSignal, string>()
  return {
    grant(signal: AbortSignal, fingerprint: string) { granted.set(signal, fingerprint) },
    /** True once if the review is still exactly what the person approved. */
    redeem(signal: AbortSignal, current: string | undefined) {
      const seen = granted.get(signal)
      granted.delete(signal)
      return !signal.aborted && reviewMatches(current, seen)
    },
  }
}
export type ApprovalGate = ReturnType<typeof createApprovalGate>
