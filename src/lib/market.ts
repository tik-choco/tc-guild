import { canonicalJson } from '@tik-choco/mistseed/envelope'
import { PROFILE_TYPE } from '@tik-choco/mistseed/profile'
import type { DidSigner } from '@tik-choco/mistsign/agreement'
import { storagePrefix } from '../crypto/identity'
import { startNetwork } from './network'
import type { NetworkStatus } from './network'
import { listed, offerType, readOffer, supersedesOffer, writeOffer } from './offers'
import type { ListedOffer, OfferInput, OfferRecord } from './offers'
import { decideRental, makePrivateBody, makeRental, readContext, readRental, receiveRental, receiveRoom } from './rentals'
import type { Rental } from './rentals'
import type { ProfileDirectory } from './profiles'
import { agreementHash, object, roomIdValid } from './wire'

type LocalOffer = { record: OfferRecord; roomId?: string }
export type LocalRental = { rental: Rental; roomId?: string; sent?: boolean }
type View = { offers: ListedOffer[]; rentals: LocalRental[]; network: NetworkStatus }

export async function openMarket(signer: DidSigner, changed: (view: View) => void, failed: () => void,
  profiles?: Pick<ProfileDirectory, 'currentRecord' | 'receive' | 'bindVerifiedDelegation' | 'delegation'>,
) {
  const offers = new Map<string, LocalOffer>()
  const rentals = new Map<string, LocalRental>()
  const storage = localStorage
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
  const prefix = storagePrefix + signer.did + ':'
  const sentKey = (id: string) => prefix + 'sent:' + id

  for (const key of keys) {
    if (!key?.startsWith(prefix)) continue
    let value: unknown
    try { value = JSON.parse(storage.getItem(key) ?? '') }
    catch { continue }
    if (!object(value)) continue
    if (key.startsWith(prefix + 'offer:')) {
      const record = object(value.record) ? await readOffer(JSON.stringify(value.record)) : undefined
      if (!record || key !== prefix + 'offer:' + record.recordId) continue
      const room = record.fromId === signer.did && listed(record) && roomIdValid(value.roomId) ? value.roomId : undefined
      offers.set(record.recordId, { record, roomId: room })
    } else if (key.startsWith(prefix + 'rental:')) {
      const context = readContext(value.context)
      if (!context || key !== prefix + 'rental:' + context.id
        || (context.provider !== signer.did && context.consumer !== signer.did)) continue
      const rental = await readRental(value.bundle, context)
      if (rental) rentals.set(context.id, {
        rental, roomId: rental.status === 'formed' && roomIdValid(value.roomId) ? value.roomId : undefined,
        sent: storage.getItem(sentKey(context.id)) === '1',
      })
    }
  }

  let status: NetworkStatus = { state: 'joining', peers: 0 }
  let queue = Promise.resolve()
  function apply<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn)
    queue = next.then(() => {}, () => {})
    return next
  }
  function snapshot(): View {
    return {
      offers: [...offers.values()].map(entry => entry.record).filter(listed)
        .sort((a, b) => b.ts - a.ts),
      rentals: [...rentals.values()].sort((a, b) => b.rental.bundle.proposal.createdAt.localeCompare(a.rental.bundle.proposal.createdAt)),
      network: status,
    }
  }

  const notify = () => changed(snapshot())

  function storeOffer(record: OfferRecord, roomId?: string) {
    const key = record.recordId
    const entry = { record, roomId }
    storage.setItem(prefix + 'offer:' + key, JSON.stringify(entry))
    offers.set(key, entry)
    notify()
  }

  function storeRental(rental: Rental, roomId?: string) {
    storage.setItem(prefix + 'rental:' + rental.context.id, JSON.stringify({ context: rental.context, bundle: rental.bundle, roomId }))
    rentals.set(rental.context.id, { rental, roomId, sent: rentals.get(rental.context.id)?.sent })
    notify()
  }

  async function sendRental({ rental, roomId }: LocalRental, toDid?: string) {
    const isProvider = rental.context.provider === signer.did
    if (isProvider ? rental.status === 'pending' : rental.status !== 'pending') return
    const { to, message } = makePrivateBody(rental, signer.did)
    if (toDid && to !== toDid) return
    const packetSent = await network.sendPrivate(to, message)
    let sent = !isProvider && packetSent
    if (isProvider && rental.status === 'formed' && roomId) {
      sent = await network.sendPrivate(to, { kind: 'room', id: rental.context.id, roomId })
    }
    const id = rental.context.id
    const current = rentals.get(id)
    if (!sent || !current || current.sent) return
    // The UI tracks handoff to the transport. Delivery and retry behavior use the signed rental as before.
    try { storage.setItem(sentKey(id), '1') }
    catch { /* The send indicator is still available in this tab. */ }
    rentals.set(id, { ...current, sent: true })
    notify()
  }

  function syncPrivate(to?: string) {
    void (async () => {
      for (const entry of rentals.values()) await sendRental(entry, to)
    })().catch(failed)
  }

  const network = startNetwork({
    signer,
    *snapshot() {
      const profile = profiles?.currentRecord()
      if (profile) yield profile
      for (const { record } of offers.values()) yield record
    },
    changed(next) { status = next; notify() },
    delegation: () => profiles?.delegation(),
    connected(did, delegation) {
      if (delegation) profiles?.bindVerifiedDelegation(delegation)
      syncPrivate(did)
    },
    retryPrivate: syncPrivate,
    receiveRecord(bytes, type) {
      if (type === PROFILE_TYPE && profiles) return profiles.receive(bytes).catch(failed)
      if (type !== offerType) return Promise.resolve()
      return apply(async () => {
        const record = await readOffer(bytes)
        if (!record) return
        const current = offers.get(record.recordId)
        if (current?.record.signature !== record.signature && await supersedesOffer(record, current?.record)) {
          storeOffer(record, listed(record) ? current?.roomId : undefined)
        }
      }).catch(failed)
    },
    receivePrivate(message, from) {
      return apply(async () => {
        if (!agreementHash(message.id)) return
        const previous = rentals.get(message.id)
        if (message.kind === 'room') {
          const roomId = receiveRoom(message, from, signer.did, previous?.rental)
          if (roomId && previous && !previous.roomId) storeRental(previous.rental, roomId)
          return
        }
        if (previous && message.kind === 'request') return
        if (previous && message.kind === 'response' && object(message.bundle) && canonicalJson(previous.rental.bundle) === canonicalJson(message.bundle)) return
        const rental = await receiveRental(message, from, signer.did, previous?.rental)
        if (!rental) return
        if (!previous && !offers.has(rental.offer.recordId)) return
        storeRental(rental, rental.status === 'formed' ? previous?.roomId : undefined)
      }).catch(failed)
    },
  })

  return {
    snapshot,
    getRoom: (key: string) => offers.get(key)?.roomId ?? '',
    save(input: OfferInput, displayName: string, roomId: string | undefined, key?: string,
      { expectedRevision, signal }: { expectedRevision?: number; signal?: AbortSignal } = {}) {
      return apply(async () => {
        signal?.throwIfAborted()
        const current = key === undefined ? undefined : offers.get(key)
        if (key !== undefined && !current) throw new Error('offerUnavailable')
        if (expectedRevision !== undefined && current?.record.rev !== expectedRevision) throw new Error('offerChanged')
        if (roomId && !roomIdValid(roomId)) throw new Error('invalidRoom')
        const record = await writeOffer(signer, input, displayName, current?.record)
        signal?.throwIfAborted()
        // An omitted Room ID leaves the local value intact. The editor can clear it explicitly.
        storeOffer(record, roomId === undefined ? current?.roomId : roomId || undefined)
        network.publish(record)
        return record.recordId
      })
    },
    remove(key: string) {
      return apply(async () => {
        const current = offers.get(key)?.record
        if (!current) throw new Error('offerUnavailable')
        const record = await writeOffer(signer, undefined, '', current)
        storeOffer(record)
        network.publish(record)
      })
    },
    request(offer: ListedOffer) {
      return apply(async () => {
        const key = offer.recordId
        const current = offers.get(key)?.record
        if (!current || !listed(current) || current.signature !== offer.signature) throw new Error('offerChanged')
        const existing = [...rentals.values()].some(({ rental }) => rental.context.consumer === signer.did
          && rental.status === 'pending' && rental.offer.recordId === key)
        if (existing) throw new Error('alreadyPending')
        const rental = await makeRental(current, signer)
        storeRental(rental)
        syncPrivate(rental.context.provider)
      })
    },
    decide(id: string, choice: 'accept' | 'reject', signal?: AbortSignal, reviewStillMatches?: () => boolean) {
      return apply(async () => {
        signal?.throwIfAborted()
        const previous = rentals.get(id)?.rental
        // Check eligibility first: a request this user cannot decide is not a missing Room ID.
        if (!previous || previous.status !== 'pending' || previous.context.provider !== signer.did) throw new Error('invalidRental')
        const roomId = choice === 'accept' ? offers.get(previous.offer.recordId)?.roomId : undefined
        // Check at the head of the market queue, where the state being signed is known.
        if (reviewStillMatches && !reviewStillMatches()) throw new Error('notReviewed')
        if (choice === 'accept' && !roomId) throw new Error('missingRoom')
        const rental = await decideRental(previous, choice, signer)
        signal?.throwIfAborted()
        storeRental(rental, roomId)
        syncPrivate(rental.context.consumer)
      })
    },
    publishProfile() {
      const record = profiles?.currentRecord()
      if (record) network.publish(record)
    },
    dispose: network.dispose,
  }
}
export type Market = Awaited<ReturnType<typeof openMarket>>
