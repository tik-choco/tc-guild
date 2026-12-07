import type { Bundle } from '@tik-choco/mistsign/agreement'
import { readContext, readRental } from '../rentals'
import type { RentalContext } from '../rentals'
import { fields } from '../wire'
import { contractOf } from './contract'
import type { Contract } from './contract'
import type { ServiceApi } from './serviceApi'
import { readUsagePage, utcDay } from './usage'
import type { UsageEvent, UsageReport } from './usage'

export type AgentEntry = {
  contract: Contract
  evidence: { context: RentalContext; bundle: Bundle }
  state: UsageReport['state']
  /** `pending`: a PUT was sent without a confirmed result, so the grant may exist and must still be removed. */
  grant: 'none' | 'pending' | 'applied' | 'removed'
  /** Events from `from` until `until` (or the end of the contract) belong to this contract. */
  from?: number
  until?: number
  used: number
  byDay: Record<string, number>
  /** Nonzero once the event log reports a gap after the grant was applied. */
  gaps: number
}
export type AgentState = {
  v: 1
  entries: Record<string, AgentEntry>
  /** Highest processed seq for each providing node, so a replayed page is counted once. */
  cursors: Record<string, number>
}
export type AgentStore = { load(): AgentState | undefined; save(state: AgentState): void }
export type AgentSummary = Omit<UsageReport, 'issuedAt'> & { id: string; consumer: string }

export class AgentError extends Error {
  constructor(readonly code: 'invalidEvidence' | 'notPaired' | 'wrongProvider' | 'unknownContract') { super(code) }
}

const maxFutureStart = 300_000
const maxPages = 20

export async function openAgent({ providerDid, service, store, now = Date.now }:
  { providerDid: string; service: ServiceApi; store: AgentStore; now?: () => number }) {
  const state: AgentState = { v: 1, entries: {}, cursors: {} }
  const saved = store.load()
  if (saved?.v === 1) {
    state.cursors = { ...saved.cursors }
    // Stored evidence is verified again, so a damaged or edited state file cannot create a grant.
    for (const entry of Object.values(saved.entries)) {
      try {
        const context = readContext(entry.evidence.context)
        const rental = context && await readRental(entry.evidence.bundle, context)
        const contract = rental && contractOf(rental)
        if (contract && contract.provider === providerDid) state.entries[contract.id] = { ...entry, contract }
      } catch { /* A damaged entry is dropped and never granted. */ }
    }
  }

  // Calls run one at a time: a submit, a poll and a timer tick never interleave their API calls.
  let queue: Promise<unknown> = Promise.resolve()
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task)
    queue = next.then(() => {}, () => {})
    return next
  }

  const persist = () => store.save(state)
  const mayExist = ({ grant }: AgentEntry) => grant === 'pending' || grant === 'applied'

  function attribute(event: UsageEvent) {
    for (const entry of Object.values(state.entries)) {
      const { contract } = entry
      if (contract.consumer !== event.did || entry.from === undefined || event.at < entry.from
        || event.at >= Math.min(contract.end, entry.until ?? Infinity)) continue
      entry.used += event.requests
      const day = utcDay(event.at)
      entry.byDay[day] = (entry.byDay[day] ?? 0) + event.requests
      return
    }
  }

  async function reconcileNow() {
    const at = now()
    const failures: string[] = []
    const ordered = Object.values(state.entries).sort((a, b) => a.contract.start - b.contract.start || a.contract.id.localeCompare(b.contract.id))
    // One grant exists per consumer DID, so the earliest unfinished contract holds it and an overlapping one waits.
    const holders = new Set<string>()
    for (const entry of ordered) {
      if (entry.state === 'cancelled') continue
      if (at >= entry.contract.end) entry.state = 'ended'
      else if (holders.has(entry.contract.consumer)) entry.state = 'conflict'
      else { entry.state = 'active'; holders.add(entry.contract.consumer) }
    }
    const attempt = async (task: () => Promise<void>) => {
      try { await task() }
      catch (error) { failures.push(error instanceof Error ? error.message : 'failed') }
    }
    // Removals first, so a contract that takes over a DID never meets the previous grant.
    for (const entry of ordered) {
      if (!mayExist(entry) || entry.state === 'active') continue
      await attempt(async () => {
        await service.deleteGrant(entry.contract.consumer)
        entry.grant = 'removed'
        entry.until = Math.min(at, entry.contract.end)
      })
    }
    for (const entry of ordered) {
      const { contract } = entry
      if (entry.state !== 'active' || entry.grant === 'applied') continue
      if (ordered.some(other => other !== entry && mayExist(other) && other.contract.consumer === contract.consumer)) continue
      await attempt(async () => {
        // Saved before the request, so a lost response or a restart cannot leave a grant that nobody removes.
        if (entry.grant !== 'pending') entry.from = now()
        entry.grant = 'pending'
        entry.until = undefined
        persist()
        // The end time and the limit come from the signed agreement, so a retry sends the same grant.
        await service.putGrant(contract.consumer, {
          expires_at: new Date(contract.end).toISOString(), limits: { period: 'day', max_requests: contract.dailyLimit },
        })
        entry.grant = 'applied'
      })
    }
    persist()
    return failures
  }

  async function pollNow() {
    // The events endpoint omits the provider identity. Each provider has its own seq space.
    const node = await service.providerNode()
    for (let pages = 0; pages < maxPages; pages++) {
      const after = state.cursors[node] ?? 0
      const page = readUsagePage(await service.usageEvents(after))
      let cursor = after
      if (page.gap) {
        // A page can report missing events even when its cursor does not advance.
        for (const entry of Object.values(state.entries)) if (entry.from !== undefined) entry.gaps ||= 1
      }
      for (const event of [...page.events].sort((a, b) => a.seq - b.seq)) {
        if (event.seq <= cursor) continue
        cursor = event.seq
        if (event.did && event.requests > 0) attribute(event)
      }
      state.cursors[node] = Math.max(cursor, page.next)
      persist()
      if (state.cursors[node] === after || !page.events.length) break
    }
  }

  function summary(entry: AgentEntry, at: number): AgentSummary {
    const { contract } = entry
    const day = utcDay(at)
    const usedToday = entry.byDay[day] ?? 0
    const incomplete = entry.gaps > 0
    return {
      id: contract.id, consumer: contract.consumer, state: entry.state, enforced: entry.grant === 'applied',
      start: contract.start, end: contract.end, dailyLimit: contract.dailyLimit,
      used: entry.used, usedToday, day, remainingToday: incomplete ? null : Math.max(0, contract.dailyLimit - usedToday), incomplete,
    }
  }

  return {
    /** Takes the signed evidence of an agreement. Verifies both signatures and the offer before anything is granted. */
    submit(raw: unknown) {
      return serial(async () => {
        if (!fields(raw, 'context', 'bundle')) throw new AgentError('invalidEvidence')
        const context = readContext(raw.context)
        if (!context) throw new AgentError('invalidEvidence')
        if (context.provider !== providerDid) throw new AgentError('wrongProvider')
        const rental = await readRental(raw.bundle, context).catch(() => undefined)
        if (!rental) throw new AgentError('invalidEvidence')
        const existing = state.entries[context.id]
        if (rental.status === 'rejected') {
          if (existing) existing.state = 'cancelled'
        } else if (rental.status === 'formed' && !existing) {
          // A grant is keyed by the consumer's mistl DID, so an unpaired consumer cannot be enforced.
          if (context.consumer === context.consumerLeaf) throw new AgentError('notPaired')
          const contract = contractOf(rental)
          if (!contract || contract.start > now() + maxFutureStart) throw new AgentError('invalidEvidence')
          state.entries[context.id] = {
            contract, evidence: { context, bundle: rental.bundle }, state: 'active', grant: 'none', used: 0, byDay: {}, gaps: 0,
          }
        }
        const failures = await reconcileNow()
        const entry = state.entries[context.id]
        return { id: context.id, state: entry?.state ?? (rental.status === 'rejected' ? 'rejected' as const : 'pending' as const), failures }
      })
    },
    /** The provider ends a contract early. The grant is removed and the contract is reported as cancelled. */
    cancel(id: string) {
      return serial(async () => {
        const entry = state.entries[id]
        if (!entry) throw new AgentError('unknownContract')
        if (entry.state !== 'ended') entry.state = 'cancelled'
        return { id, state: entry.state, failures: await reconcileNow() }
      })
    },
    reconcile: () => serial(reconcileNow),
    poll: () => serial(pollNow),
    summaries(at = now()) {
      return Object.values(state.entries).map(entry => summary(entry, at))
    },
  }
}
export type Agent = Awaited<ReturnType<typeof openAgent>>
