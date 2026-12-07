import type { Rental } from '../rentals'

export const dayMs = 86_400_000

// The terms that the provider enforces and both parties see. Everything comes from the signed evidence bundle,
// so a retry or a restart derives the same values and never moves the end of the contract.
export type Contract = {
  id: string
  provider: string
  /** The contracting party and the key of the provider's grant: the consumer's mistl DID. */
  consumer: string
  consumerLeaf: string
  /** Epoch milliseconds. The agreement is formed when the later of the two accepting signatures is made. */
  start: number
  end: number
  durationDays: number
  dailyLimit: number
}

export function contractOf(rental: Rental): Contract | undefined {
  if (rental.status !== 'formed') return
  const times = rental.bundle.decisions.filter(decision => decision.decision === 'accept').map(decision => Date.parse(decision.signedAt))
  if (times.length < 2 || times.some(Number.isNaN)) return
  const { durationDays, dailyLimit } = rental.offer.body.terms
  const start = Math.max(...times)
  const { id, provider, consumer, consumerLeaf } = rental.context
  return { id, provider, consumer, consumerLeaf, start, end: start + durationDays * dayMs, durationDays, dailyLimit }
}
