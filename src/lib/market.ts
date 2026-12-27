import { canonicalJson } from '@tik-choco/mistseed/envelope'
import { PROFILE_TYPE } from '@tik-choco/mistseed/profile'
import type { DidSigner } from '@tik-choco/mistsign/agreement'
import { storagePrefix } from '../crypto/identity'
import { openHybridPeers } from './hybridPeers'
import { startNetwork } from './network'
import type { NetworkStatus } from './network'
import { AgentLinkError, createAgentLink, readAgentLinkConfig } from './agentLink'
import type { AgentLinkConfig } from './agentLink'
import { contractOf } from './enforcement/contract'
import { readUsageReport, signUsage, verifyUsage } from './enforcement/usage'
import type { UsageReport } from './enforcement/usage'
import { listed, offerType, readOffer, supersedesOffer, writeOffer } from './offers'
import type { ListedOffer, OfferInput, OfferRecord } from './offers'
import {
  decideRental, isConsumer, makePrivateBody, makeRental, readContext, readRental, receiveRental, receiveRoom,
} from './rentals'
import type { Rental } from './rentals'
import type { ProfileDirectory } from './profiles'
import { agreementHash, fields, object, roomIdValid } from './wire'

type LocalOffer = { record: OfferRecord; roomId?: string }
/** The latest usage report the provider signed for this agreement, as the provider and the consumer both keep it. */
export type SignedUsage = { report: UsageReport; sig: string }
export type LocalRental = { rental: Rental; roomId?: string; sent?: boolean; usage?: SignedUsage }
export type AgentStatus = { url?: string; state: 'off' | 'ok' | 'unreachable' }
type View = { offers: ListedOffer[]; rentals: LocalRental[]; network: NetworkStatus; agent: AgentStatus }
export type MarketOptions = { fetch?: typeof fetch; agentPollMs?: number }

export async function openMarket(signer: DidSigner, changed: (view: View) => void, failed: () => void,
  profiles?: Pick<ProfileDirectory, 'currentRecord' | 'receive' | 'bindVerifiedDelegation' | 'delegation'>,
  { fetch: send, agentPollMs = 15_000 }: MarketOptions = {},
) {
  const offers = new Map<string, LocalOffer>()
  const rentals = new Map<string, LocalRental>()
  const storage = localStorage
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
  const prefix = storagePrefix + signer.did + ':'
  const sentKey = (id: string) => prefix + 'sent:' + id
  const usageKey = (id: string) => prefix + 'usage:' + id
  const agentKey = prefix + 'agent'
  let agentConfig: AgentLinkConfig | undefined
  let agentState: AgentStatus['state'] = 'off'
  const submitted = new Set<string>()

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
        || (context.provider !== signer.did && !isConsumer(context, signer.did))) continue
      const rental = await readRental(value.bundle, context)
      if (rental) rentals.set(context.id, {
        rental, roomId: rental.status === 'formed' && roomIdValid(value.roomId) ? value.roomId : undefined,
        sent: storage.getItem(sentKey(context.id)) === '1',
      })
    } else if (key === agentKey) {
      agentConfig = readAgentLinkConfig(value)
      if (agentConfig) agentState = 'unreachable'
    }
  }
  // Usage reports are checked against the agreement and the provider's signature again before they are shown.
  for (const [id, entry] of rentals) {
    let value: unknown
    try { value = JSON.parse(storage.getItem(usageKey(id)) ?? '') }
    catch { continue }
    const contract = contractOf(entry.rental)
    const report = contract && object(value) ? readUsageReport(value.report, contract) : undefined
    if (report && object(value) && await verifyUsage(entry.rental.context.provider, id, report, value.sig)) {
      entry.usage = { report, sig: value.sig as string }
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
      agent: { url: agentConfig?.url, state: agentState },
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
    const current = rentals.get(rental.context.id)
    rentals.set(rental.context.id, { rental, roomId, sent: current?.sent, usage: current?.usage })
    notify()
  }

  function storeUsage(id: string, usage: SignedUsage) {
    const current = rentals.get(id)
    if (!current) return
    try { storage.setItem(usageKey(id), JSON.stringify(usage)) }
    catch { /* The report is still shown in this tab. */ }
    rentals.set(id, { ...current, usage })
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

  async function sendUsage({ rental, usage }: LocalRental, toDid?: string) {
    const { context } = rental
    if (!usage || context.provider !== signer.did || (toDid && context.consumerLeaf !== toDid)) return
    await network.sendPrivate(context.consumerLeaf, { kind: 'usage', id: context.id, report: usage.report, sig: usage.sig })
  }

  function syncPrivate(to?: string) {
    void (async () => {
      for (const entry of rentals.values()) {
        await sendRental(entry, to)
        await sendUsage(entry, to)
      }
    })().catch(failed)
  }

  // The provider's agent holds the manage token and talks to mistl. This tab only hands it the signed agreements
  // and signs the usage summaries it returns, so the consumer can check who vouches for the numbers.
  let syncing: Promise<void> | undefined
  // One round at a time, so a timer tick and a button press never publish the same report twice.
  function syncAgent() {
    return syncing ??= runAgentSync().finally(() => { syncing = undefined })
  }

  async function runAgentSync() {
    const config = agentConfig
    if (!config) return
    const link = createAgentLink(config, send)
    try {
      for (const { rental } of [...rentals.values()]) {
        const { id, provider } = rental.context
        if (provider !== signer.did || rental.status === 'pending' || submitted.has(id)) continue
        try { await link.submit({ context: rental.context, bundle: rental.bundle }) }
        catch (error) { if (!(error instanceof AgentLinkError && error.permanent)) throw error }
        // Evidence the agent refuses outright is not sent again; every other failure is retried.
        submitted.add(id)
      }
      for (const summary of await link.summaries()) await publishUsage(summary)
      if (agentConfig === config) agentState = 'ok'
    } catch {
      if (agentConfig === config) agentState = 'unreachable'
    }
    notify()
  }

  async function publishUsage(summary: unknown) {
    if (!object(summary) || typeof summary.id !== 'string') return
    const entry = rentals.get(summary.id)
    const contract = entry && contractOf(entry.rental)
    if (!entry || !contract || contract.provider !== signer.did || summary.consumer !== contract.consumer) return
    const body: Record<string, unknown> = { ...summary, issuedAt: Date.now() }
    delete body.id
    delete body.consumer
    const report = readUsageReport(body, contract)
    if (!report) return
    const { issuedAt, ...material } = report
    const previous = entry.usage?.report
    if (previous) {
      const { issuedAt: before, ...kept } = previous
      if (canonicalJson(kept) === canonicalJson(material) && issuedAt - before < 600_000) return
    }
    const usage = { report, sig: await signUsage(signer, contract.id, report) }
    storeUsage(contract.id, usage)
    const current = rentals.get(contract.id)
    if (current) await sendUsage(current)
  }

  function loadAgent(config: AgentLinkConfig | undefined) {
    agentConfig = config
    agentState = config ? 'unreachable' : 'off'
    submitted.clear()
    notify()
    if (config) void syncAgent()
  }
  const agentTimer = setInterval(() => { void syncAgent() }, agentPollMs)

  const network = startNetwork({
    signer,
    hybridPeers: openHybridPeers(storage, prefix + 'hybrid-peers'),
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
        if (message.kind === 'usage') {
          // Only the provider of a formed agreement can report on it, and only in the terms the consumer signed.
          const id = message.id
          const contract = previous && isConsumer(previous.rental.context, signer.did) && from === previous.rental.context.provider
            ? contractOf(previous.rental) : undefined
          const report = contract && fields(message, 'kind', 'id', 'report', 'sig') ? readUsageReport(message.report, contract) : undefined
          if (!previous || !report || !await verifyUsage(from, id, report, message.sig)) return
          if (!previous.usage || previous.usage.report.issuedAt < report.issuedAt) storeUsage(id, { report, sig: message.sig as string })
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

  const market = {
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
        const existing = [...rentals.values()].some(({ rental }) => isConsumer(rental.context, signer.did)
          && rental.status === 'pending' && rental.offer.recordId === key)
        if (existing) throw new Error('alreadyPending')
        // The contracting party is the mistl DID this browser is paired with; without a pairing there is none.
        const rental = await makeRental(current, signer, profiles?.delegation())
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
        syncPrivate(rental.context.consumerLeaf)
        void syncAgent()
      })
    },
    /** Ends a formed agreement early. The agent removes the grant and the consumer is told the agreement is cancelled. */
    cancel(id: string) {
      return apply(async () => {
        const entry = rentals.get(id)
        if (!entry || entry.rental.context.provider !== signer.did || entry.rental.status !== 'formed') throw new Error('invalidRental')
        if (!agentConfig) throw new Error('agentUnavailable')
        const link = createAgentLink(agentConfig, send)
        try {
          if (!submitted.has(id)) await link.submit({ context: entry.rental.context, bundle: entry.rental.bundle })
          await link.cancel(id)
        } catch { throw new Error('agentUnavailable') }
        submitted.add(id)
        await syncAgent()
      })
    },
    agentStatus: (): AgentStatus => ({ url: agentConfig?.url, state: agentState }),
    /** Saves or clears where the provider's agent listens. The token stays in this browser's storage for this DID. */
    configureAgent(value: { url: string; token: string } | undefined) {
      const config = value && readAgentLinkConfig(value)
      if (value && !config) throw new Error('invalidAgent')
      if (config) storage.setItem(agentKey, JSON.stringify(config))
      else storage.removeItem(agentKey)
      loadAgent(config)
    },
    publishProfile() {
      const record = profiles?.currentRecord()
      if (record) network.publish(record)
    },
    dispose() {
      clearInterval(agentTimer)
      network.dispose()
    },
  }
  if (agentConfig) void syncAgent()
  return market
}
export type Market = Awaited<ReturnType<typeof openMarket>>
