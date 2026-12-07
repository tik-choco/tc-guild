import { beforeAll, describe, expect, it } from 'vitest'
import { listed, writeOffer } from '../offers'
import type { ListedOffer } from '../offers'
import { decideRental, makeRental } from '../rentals'
import type { Rental } from '../rentals'
import { makeSigner, pairedSigner } from '../testkit'
import { AgentError, openAgent } from './agent'
import type { AgentState, AgentStore } from './agent'
import { contractOf, dayMs } from './contract'
import { createServiceApi, ServiceError } from './serviceApi'
import type { GrantBody, ServiceApi } from './serviceApi'
import { utcDay } from './usage'

type Signer = Awaited<ReturnType<typeof makeSigner>>
type Paired = Awaited<ReturnType<typeof pairedSigner>>
let provider: Signer
let paired: Paired
let offer: ListedOffer
let formed: Rental
const providerNodeId = '0123456789abcdef'

const evidence = (rental: Rental) => ({ context: rental.context, bundle: rental.bundle })
const form = async () => decideRental(await makeRental(offer, paired.leaf, paired.delegation), 'accept', provider)

beforeAll(async () => {
  provider = await makeSigner()
  paired = await pairedSigner()
  const record = await writeOffer(provider, {
    title: 'Grant QA', description: 'grants', models: [{ name: 'm', description: '' }],
    terms: { durationDays: 7, dailyLimit: 30, notes: '' }, tags: [], lang: 'en',
  }, 'Provider')
  if (!listed(record)) throw new Error('Expected a live offer')
  offer = record
  formed = await form()
})

// A stand-in for mistl's Service API that records calls and can fail on demand.
function fakeService() {
  const calls: { op: 'put' | 'delete'; did: string; body?: GrantBody }[] = []
  const control = {
    failPut: 0, losePut: false, failDelete: 0, node: providerNodeId,
    usage: (after: number): unknown => ({ events: [], next: after, oldest: null, gap: false }),
  }
  const api: ServiceApi = {
    async putGrant(did, body) {
      if (control.failPut > 0) { control.failPut -= 1; throw new ServiceError('putGrant', 503) }
      calls.push({ op: 'put', did, body })
      if (control.losePut) throw new ServiceError('putGrant')
    },
    async deleteGrant(did) {
      if (control.failDelete > 0) { control.failDelete -= 1; throw new ServiceError('deleteGrant', 503) }
      calls.push({ op: 'delete', did })
    },
    async providerNode() { return control.node },
    async usageEvents(after) { return control.usage(after) },
  }
  return { api, calls, control }
}

function memoryStore() {
  const box: { state?: AgentState } = {}
  const store: AgentStore = {
    load: () => box.state && structuredClone(box.state),
    save(state) { box.state = structuredClone(state) },
  }
  return { store, box }
}

async function start() {
  const service = fakeService()
  const memory = memoryStore()
  const clock = { now: Date.now() }
  const agent = await openAgent({ providerDid: provider.did, service: service.api, store: memory.store, now: () => clock.now })
  type Event = { seq: number; at?: number; did?: string | null; service?: string; action?: string; requests?: number }
  const page = (events: Event[], extra: object = {}) => ({
    next: Math.max(0, ...events.map(event => event.seq)), oldest: events[0]?.seq ?? null, gap: false, ...extra,
    events: events.map(event => ({
      seq: event.seq, at: new Date(event.at ?? clock.now).toISOString(), service: event.service ?? 'ai',
      action: event.action ?? 'infer', requests: event.requests ?? 1,
      ...(event.did !== null && { did: event.did ?? paired.root.did }),
    })),
  })
  return { agent, clock, page, ...service, ...memory }
}

describe('grants', () => {
  it('grants the consumer DID until the end of the agreement with its own daily limit', async () => {
    const { agent, calls } = await start()
    const contract = contractOf(formed)
    if (!contract) throw new Error('Expected a contract')
    expect(contract.consumer).toBe(paired.root.did)
    expect(contract.end - contract.start).toBe(7 * dayMs)
    await expect(agent.submit(evidence(formed))).resolves.toMatchObject({ id: formed.context.id, state: 'active', failures: [] })
    expect(calls).toEqual([{
      op: 'put', did: paired.root.did,
      body: { expires_at: new Date(contract.end).toISOString(), limits: { period: 'day', max_requests: 30 } },
    }])
    // The grant is for the mistl DID, never for the browser key that signed.
    expect(calls[0].did).not.toBe(paired.leaf.did)
  })

  it('sends the same end time on every retry and never grants twice', async () => {
    const { agent, calls, control, clock } = await start()
    const contract = contractOf(formed)
    control.failPut = 1
    await expect(agent.submit(evidence(formed))).resolves.toMatchObject({ state: 'active', failures: ['service putGrant 503'] })
    expect(calls).toEqual([])
    clock.now += 3 * 3_600_000
    expect(await agent.reconcile()).toEqual([])
    await agent.submit(evidence(formed))
    await agent.reconcile()
    // One PUT, with the end derived from the signed agreement and not from the time of the retry.
    expect(calls).toHaveLength(1)
    expect(calls[0].body?.expires_at).toBe(new Date(contract?.end ?? 0).toISOString())
    expect(agent.summaries()[0]).toMatchObject({ enforced: true, state: 'active' })
  })

  it('removes the grant when the agreement is cancelled, once, and retries a failed removal', async () => {
    const { agent, calls, control } = await start()
    await agent.submit(evidence(formed))
    control.failDelete = 1
    await expect(agent.cancel(formed.context.id)).resolves.toMatchObject({ state: 'cancelled', failures: ['service deleteGrant 503'] })
    expect(agent.summaries()[0]).toMatchObject({ state: 'cancelled', enforced: true })
    await agent.reconcile()
    await agent.cancel(formed.context.id)
    await agent.reconcile()
    expect(calls.map(call => call.op)).toEqual(['put', 'delete'])
    expect(calls[1].did).toBe(paired.root.did)
    expect(agent.summaries()[0]).toMatchObject({ state: 'cancelled', enforced: false })
    await expect(agent.cancel('sha256:' + '1'.repeat(64))).rejects.toMatchObject({ code: 'unknownContract' })
  })

  it('removes a grant whose PUT response was lost, also after a restart', async () => {
    for (const restart of [false, true]) {
      const { agent, api, calls, control, store, clock } = await start()
      control.losePut = true
      await expect(agent.submit(evidence(formed))).resolves.toMatchObject({ failures: ['service putGrant'] })
      expect(agent.summaries()[0]).toMatchObject({ enforced: false })
      const current = restart
        ? await openAgent({ providerDid: provider.did, service: api, store, now: () => clock.now }) : agent
      await expect(current.cancel(formed.context.id)).resolves.toMatchObject({ state: 'cancelled', failures: [] })
      await current.reconcile()
      expect(calls.map(call => call.op)).toEqual(['put', 'delete'])
    }
  })

  it('removes the grant after the end time', async () => {
    const { agent, calls, clock } = await start()
    const contract = contractOf(formed)
    await agent.submit(evidence(formed))
    clock.now = (contract?.end ?? 0) - 1
    await agent.reconcile()
    expect(calls.map(call => call.op)).toEqual(['put'])
    clock.now = contract?.end ?? 0
    await agent.reconcile()
    await agent.reconcile()
    expect(calls.map(call => call.op)).toEqual(['put', 'delete'])
    expect(agent.summaries()[0]).toMatchObject({ state: 'ended', enforced: false })
  })

  it('grants nothing for a rejected agreement', async () => {
    const { agent, calls } = await start()
    const rejected = await decideRental(await makeRental(offer, paired.leaf, paired.delegation), 'reject', provider)
    await expect(agent.submit(evidence(rejected))).resolves.toMatchObject({ state: 'rejected' })
    expect(calls).toEqual([])
    expect(agent.summaries()).toEqual([])
  })

  it('does not grant for tampered, foreign or unsigned evidence', async () => {
    const { agent, calls } = await start()
    const swapped = structuredClone(evidence(formed))
    swapped.bundle.proposal.subjects[0].inlineBase64 = btoa('tampered')
    const forgedSignature = structuredClone(evidence(formed))
    const [accepted] = forgedSignature.bundle.decisions
    accepted.signature = (accepted.signature.startsWith('A') ? 'B' : 'A') + accepted.signature.slice(1)
    // Editing the signed terms (for example a longer duration) no longer matches the agreement ID.
    const longer = structuredClone(evidence(formed))
    const terms = longer.bundle.proposal.terms as { text: string }
    terms.text = terms.text.replace('"durationDays":7', '"durationDays":3650') + ' '
    const otherConsumer = { ...evidence(formed), context: { ...formed.context, consumer: provider.did } }
    for (const bad of [swapped, forgedSignature, longer, otherConsumer, { context: formed.context }, null, 'text']) {
      await expect(agent.submit(bad)).rejects.toBeInstanceOf(AgentError)
    }
    // Only the provider that signed the agreement can submit it.
    const stranger = await openAgent({ providerDid: paired.root.did, service: fakeService().api, store: memoryStore().store })
    await expect(stranger.submit(evidence(formed))).rejects.toMatchObject({ code: 'wrongProvider' })
    expect(calls).toEqual([])
    expect(agent.summaries()).toEqual([])
  })

  it('lets only one agreement hold a consumer DID and hands over when it ends', async () => {
    const { agent, calls } = await start()
    const second = await form()
    await agent.submit(evidence(formed))
    await expect(agent.submit(evidence(second))).resolves.toMatchObject({ state: 'conflict' })
    expect(calls.map(call => call.op)).toEqual(['put'])
    await agent.cancel(formed.context.id)
    expect(calls.map(call => call.op)).toEqual(['put', 'delete', 'put'])
    expect(agent.summaries().find(summary => summary.id === second.context.id)).toMatchObject({ state: 'active', enforced: true })
  })

  it('verifies stored evidence again when it restarts', async () => {
    const first = await start()
    await first.agent.submit(evidence(formed))
    const state = structuredClone(first.box.state)
    if (!state) throw new Error('Expected saved state')
    const reopened = await openAgent({ providerDid: provider.did, service: fakeService().api, store: { load: () => structuredClone(state), save() {} } })
    expect(reopened.summaries()).toHaveLength(1)
    const [entry] = Object.values(state.entries)
    entry.evidence.bundle.proposal.subjects[0].inlineBase64 = btoa('edited')
    const damaged = await openAgent({ providerDid: provider.did, service: fakeService().api, store: { load: () => structuredClone(state), save() {} } })
    expect(damaged.summaries()).toEqual([])
  })
})

describe('usage', () => {
  it('sums recorded AI requests of the verified consumer DID once, even when a page is read again', async () => {
    const { agent, control, page, clock } = await start()
    await agent.submit(evidence(formed))
    const stranger = (await makeSigner()).did
    control.usage = () => page([
      { seq: 1, requests: 2 }, { seq: 2, service: 'escrow', action: 'read' }, { seq: 3, did: stranger }, { seq: 4 },
      // Before the grant was in place, so not under this agreement.
      { seq: 5, at: clock.now - dayMs }, { seq: 6, did: null },
    ])
    await agent.poll()
    await agent.poll()
    expect(agent.summaries()[0]).toMatchObject({ used: 3, usedToday: 3, remainingToday: 27, incomplete: false, day: utcDay(clock.now) })
    // New events add to the count, and a page that reaches back to seq 4 adds nothing twice.
    control.usage = () => page([{ seq: 4 }, { seq: 7 }, { seq: 8 }])
    await agent.poll()
    expect(agent.summaries()[0]).toMatchObject({ used: 5, usedToday: 5, remainingToday: 25 })
  })

  it('follows the seq cursor and keeps a separate cursor for each node', async () => {
    const { agent, control, page } = await start()
    await agent.submit(evidence(formed))
    const asked: number[] = []
    control.usage = after => { asked.push(after); return after === 0 ? page([{ seq: 1 }, { seq: 2 }]) : page([], { next: after }) }
    await agent.poll()
    await agent.poll()
    expect(asked).toEqual([0, 2, 2])
    // A new node id starts its own seq space, so its seq 1 is a new event.
    control.node = 'fedcba9876543210'
    control.usage = after => { asked.push(after); return after === 0 ? page([{ seq: 1 }]) : page([], { next: after }) }
    await agent.poll()
    expect(agent.summaries()[0]).toMatchObject({ used: 3 })
    control.node = providerNodeId
    await agent.poll()
    expect(asked).toEqual([0, 2, 2, 0, 1, 2])
  })

  it('treats a gap as missing events: the count stays and the remainder is unknown', async () => {
    const { agent, control, page } = await start()
    await agent.submit(evidence(formed))
    control.usage = () => page([{ seq: 1 }, { seq: 2 }])
    await agent.poll()
    expect(agent.summaries()[0]).toMatchObject({ used: 2, remainingToday: 28, incomplete: false })
    control.usage = () => page([], { gap: true, next: 2 })
    await agent.poll()
    expect(agent.summaries()[0]).toMatchObject({ used: 2, remainingToday: null, incomplete: true })
    control.usage = () => page([{ seq: 10 }], { gap: true })
    await agent.poll()
    expect(agent.summaries()[0]).toMatchObject({ used: 3, usedToday: 3, remainingToday: null, incomplete: true })
    // Reading the same gap page again keeps the lower bound and does not reset anything to zero.
    await agent.poll()
    expect(agent.summaries()[0]).toMatchObject({ used: 3, remainingToday: null, incomplete: true })
  })

  it('stops counting on an unexpected response instead of counting zero', async () => {
    const { agent, control, page } = await start()
    await agent.submit(evidence(formed))
    control.usage = () => page([{ seq: 1 }])
    await agent.poll()
    control.usage = () => ({ events: [{ seq: 2 }] })
    await expect(agent.poll()).rejects.toThrow('usageShape')
    control.usage = () => ({ ...page([{ seq: 2 }]), gap: 'no' })
    await expect(agent.poll()).rejects.toThrow('usageShape')
    expect(agent.summaries()[0]).toMatchObject({ used: 1 })
  })

  it('keeps the count and cursors across a restart', async () => {
    const first = await start()
    await first.agent.submit(evidence(formed))
    first.control.usage = () => first.page([{ seq: 1 }, { seq: 2 }])
    await first.agent.poll()
    const state = structuredClone(first.box.state)
    const asked: number[] = []
    const reopened = await openAgent({
      providerDid: provider.did, now: () => first.clock.now,
      service: { ...fakeService().api, usageEvents: async after => { asked.push(after); return first.page([{ seq: 1 }, { seq: 2 }]) } },
      store: { load: () => structuredClone(state), save() {} },
    })
    await reopened.poll()
    expect(asked[0]).toBe(2)
    expect(reopened.summaries()[0]).toMatchObject({ used: 2 })
  })

  it('reads the documented Service API using the provider ID from info', async () => {
    const { clock, page, store } = await start()
    const requests: string[] = []
    const base = 'http://127.0.0.1:12345/service/v1'
    const token = 'mock-manage-token'
    const service = createServiceApi({ baseUrl: base, token, fetch: async (url, init) => {
      expect(init?.headers).toMatchObject({ authorization: 'Bearer ' + token })
      const path = String(url).slice(base.length)
      requests.push(`${init?.method} ${path}`)
      if (path.startsWith('/grants/')) return Response.json({})
      if (path === '/info') return Response.json({ api: 1, node_id: providerNodeId })
      if (path === '/usage/events?after=0&limit=500') return Response.json(page([{ seq: 1, requests: 2 }]))
      if (path === '/usage/events?after=1&limit=500') return Response.json(page([], { next: 1 }))
      throw new Error('Unexpected path ' + path)
    } })
    const agent = await openAgent({ providerDid: provider.did, now: () => clock.now, service, store })
    await agent.submit(evidence(formed))
    await agent.poll()
    expect(agent.summaries()[0]).toMatchObject({ used: 2, remainingToday: 28 })
    expect(requests).toEqual([
      'PUT /grants/ai/' + encodeURIComponent(paired.root.did),
      'GET /info', 'GET /usage/events?after=0&limit=500', 'GET /usage/events?after=1&limit=500',
    ])
  })
})
