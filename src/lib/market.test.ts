import { PEER_ENVELOPE_MAX_BYTES } from '@tik-choco/mistseed/envelope'
import { createDidIdentity, didSignerFromIdentity } from '@tik-choco/mistseed/identity/core'
import { EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from '@tik-choco/mistlib-web'
import { afterEach, expect, it, vi } from 'vitest'
import { contractOf } from './enforcement/contract'
import { openMarket } from './market'
import type { Market, MarketOptions } from './market'
import { pairedSigner } from './testkit'
import type { OfferInput } from './offers'
import { publicRoom } from './room'
import { decodeFrame } from './wire'

type Listener = (type: number, from: string, bytes: unknown) => void
type Frame = { from: string; to: string | null; bytes: Uint8Array }
const link = vi.hoisted(() => {
  const peers = new Map<string, Listener>()
  const frames: Frame[] = []
  let opening: string
  const initialBlockRule: (frame: Frame) => boolean = () => false
  return {
    peers,
    frames,
    next() { opening = crypto.randomUUID(); return opening },
    current: () => opening,
    blocked: initialBlockRule,
    order: [] as string[],
  }
})

vi.mock('@tik-choco/mistseed/node', () => ({
  currentNodeId: link.current,
  subscribeRoom(room: string, listener: Listener) {
    expect(room).toBe(publicRoom)
    link.order.push('subscribe')
    const id = link.current()
    link.peers.set(id, listener)
    return () => { link.peers.delete(id) }
  },
  acquireRoom(room: string) {
    expect(room).toBe(publicRoom)
    link.order.push('acquire')
    return { ready: Promise.resolve(), release() {} }
  },
  async ensureNode() {
    const from = link.current()
    return {
      isRoomJoined: () => true,
      sendMessage(to: string | null, bytes: Uint8Array) {
        const frame = { from, to, bytes }
        link.frames.push(frame)
        if (link.blocked(frame)) return
        for (const [id, peer] of link.peers) {
          if (id !== from && (to === null || to === id)) peer(EVENT_RAW, from, bytes)
        }
      },
    }
  },
  toBytes: (bytes: Uint8Array) => bytes,
}))

class MemoryStorage {
  readonly values = new Map<string, string>()
  get length() { return this.values.size }
  key(index: number) { return [...this.values.keys()][index] ?? null }
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

const makeSigner = async () => didSignerFromIdentity(await createDidIdentity())
const open = new Set<Market>()

afterEach(() => {
  for (const market of open) market.dispose()
  open.clear()
  link.peers.clear()
  link.frames.length = 0
  link.order.length = 0
  link.blocked = () => false
  errors.mockClear()
  vi.unstubAllGlobals()
})

const errors = vi.fn()

type Pairing = Awaited<ReturnType<typeof pairedSigner>>
const profilesFor = (pairing?: Pairing) => ({
  currentRecord: () => undefined, receive: async () => {}, bindVerifiedDelegation() {}, delegation: () => pairing?.delegation,
})

async function start(signer: Awaited<ReturnType<typeof makeSigner>>, storage: MemoryStorage, pairing?: Pairing, options?: MarketOptions) {
  vi.stubGlobal('localStorage', storage)
  const id = link.next()
  type View = Parameters<Parameters<typeof openMarket>[1]>[0]
  let view!: View
  const market = await openMarket(signer, next => { view = next }, errors, profilesFor(pairing), options)
  open.add(market)
  await vi.waitFor(() => expect(view.network.state).toBe('joined'))
  expect(link.order.slice(-2)).toEqual(['subscribe', 'acquire'])
  for (const [peer, listener] of link.peers) {
    if (peer === id) continue
    listener(EVENT_PEER_CONNECTED, id, undefined)
    link.peers.get(id)?.(EVENT_PEER_CONNECTED, peer, undefined)
  }
  return {
    id,
    market,
    view: () => view,
    close() {
      market.dispose()
      open.delete(market)
      for (const listener of link.peers.values()) listener(EVENT_PEER_DISCONNECTED, id, undefined)
    },
  }
}

it('retries an offline request, then delivers the room only to the contracting consumer', async () => {
  const [sell, other, rentPairing] = await Promise.all([makeSigner(), makeSigner(), pairedSigner()])
  const rent = rentPairing.leaf
  const providerStorage = new MemoryStorage()
  const consumerStorage = new MemoryStorage()
  const strangerStorage = new MemoryStorage()

  const first = await start(sell, providerStorage)
  const consumer = await start(rent, consumerStorage, rentPairing)
  const observer = await start(other, strangerStorage)
  const input: OfferInput = {
    title: 'Network QA', description: '試'.repeat(1500),
    models: Array.from({ length: 5 }, (_, index) => ({ name: 'model-' + index, description: '説'.repeat(200) })),
    terms: { durationDays: 2, dailyLimit: 8, notes: '' }, tags: ['chat'], lang: 'en',
  }
  const room = 'qa-private-room'
  const key = await first.market.save(input, 'test provider', room)
  await vi.waitFor(() => expect(consumer.view().offers).toHaveLength(1))
  const stale = consumer.view().offers[0]
  await expect(observer.market.save(input, '', '', key)).rejects.toThrow('notOwner')
  await expect(observer.market.remove(key)).rejects.toThrow('notOwner')
  await first.market.save({ ...input, title: 'Updated Network QA' }, 'test provider', undefined, key, { expectedRevision: stale.rev })
  expect(first.market.getRoom(key)).toBe(room)
  await vi.waitFor(() => expect(consumer.view().offers[0]?.body.title).toBe('Updated Network QA'))
  await expect(first.market.save(input, 'test provider', undefined, key, { expectedRevision: stale.rev })).rejects.toThrow('offerChanged')
  await expect(consumer.market.request(stale)).rejects.toThrow('offerChanged')
  first.close()
  await consumer.market.request(consumer.view().offers[0])
  expect(consumer.view().rentals[0].rental.status).toBe('pending')
  expect(consumer.view().rentals[0].sent).not.toBe(true)
  expect(observer.view().rentals).toHaveLength(0)

  const provider = await start(sell, providerStorage)
  await vi.waitFor(() => expect(provider.view().rentals[0]?.rental.status).toBe('pending'))
  await vi.waitFor(() => expect(consumer.view().rentals[0]?.sent).toBe(true))
  const [{ rental }] = provider.view().rentals
  // A room edit already in the market queue must be applied before checking the agent's review.
  const changeRoom = provider.market.save(input, 'test provider', 'replacement-room', key)
  await expect(provider.market.decide(rental.context.id, 'accept', new AbortController().signal,
    () => provider.market.getRoom(key) === room)).rejects.toThrow('notReviewed')
  await changeRoom
  expect(provider.view().rentals[0].rental.status).toBe('pending')
  await provider.market.save(input, 'test provider', room, key)

  // Let the signed response through and drop the smaller room delivery until the provider restarts.
  link.blocked = frame => frame.from === provider.id && frame.to === consumer.id && frame.bytes.length < PEER_ENVELOPE_MAX_BYTES
    && (decodeFrame(frame.bytes) as { kind?: string })?.kind === 'packet'
  await provider.market.decide(rental.context.id, 'accept')
  await vi.waitFor(() => expect(consumer.view().rentals[0]?.rental.status).toBe('formed'))
  await vi.waitFor(() => expect(provider.view().rentals[0]?.sent).toBe(true))
  expect(provider.view().rentals[0]).toMatchObject({ rental: { status: 'formed' }, roomId: room })
  expect(consumer.view().rentals[0]?.roomId).toBeUndefined()
  await expect(consumer.market.decide(rental.context.id, 'accept')).rejects.toThrow('invalidRental')
  provider.close()
  const reconnected = await start(sell, providerStorage)
  await vi.waitFor(() => expect(consumer.view().rentals[0]).toMatchObject({ rental: { status: 'formed' }, roomId: room }))
  expect(observer.view().rentals).toHaveLength(0)
  expect([...strangerStorage.values.values()].join('')).not.toContain(room)

  const decoder = new TextDecoder()
  expect(link.frames.some(frame => frame.to === consumer.id && frame.bytes.length > PEER_ENVELOPE_MAX_BYTES
    && (decodeFrame(frame.bytes) as { kind?: string })?.kind === 'packet')).toBe(true)
  expect(link.frames.some(frame => frame.to === observer.id
    && (decodeFrame(frame.bytes) as { kind?: string })?.kind === 'packet')).toBe(false)
  expect(link.frames.every(frame => !decoder.decode(frame.bytes).includes(room))).toBe(true)
  expect(link.frames.filter(frame => frame.to === null)
    .every(frame => (decodeFrame(frame.bytes) as { kind?: string })?.kind === 'record')).toBe(true)

  await reconnected.market.remove(key)
  await vi.waitFor(() => expect(consumer.view().offers).toHaveLength(0))
  consumer.close()
  const restored = await start(rent, consumerStorage, rentPairing)
  expect(restored.view().rentals[0]).toMatchObject({ rental: { status: 'formed' }, roomId: room, sent: true })
  expect(errors).not.toHaveBeenCalled()
})

it('needs a mistl pairing to request, and shows the provider-signed usage on both sides', async () => {
  const [sell, rentPairing, unpaired] = await Promise.all([makeSigner(), pairedSigner(), makeSigner()])
  const agentToken = 'agent-token-' + 'x'.repeat(16)
  const calls: { method: string; path: string; auth: string | null; body: string }[] = []
  let summaries: unknown[] = []
  const agentFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    calls.push({ method: init?.method ?? 'GET', path: url.pathname, auth: headers.get('authorization'), body: String(init?.body ?? '') })
    const body = url.pathname === '/v1/summaries' ? { summaries } : { id: 'x', state: 'active', failures: [] }
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  }
  const provider = await start(sell, new MemoryStorage(), undefined, { fetch: agentFetch, agentPollMs: 40 })
  const consumer = await start(rentPairing.leaf, new MemoryStorage(), rentPairing)
  const withoutPairing = await start(unpaired, new MemoryStorage())
  const input: OfferInput = {
    title: 'Usage QA', description: 'usage', models: [{ name: 'model', description: '' }],
    terms: { durationDays: 3, dailyLimit: 8, notes: '' }, tags: [], lang: 'en',
  }
  const room = 'usage-private-room'
  await provider.market.save(input, 'provider', room)
  await vi.waitFor(() => expect(consumer.view().offers).toHaveLength(1))
  await vi.waitFor(() => expect(withoutPairing.view().offers).toHaveLength(1))
  // Without a mistl pairing there is no DID to contract with, so nothing is signed or sent.
  await expect(withoutPairing.market.request(withoutPairing.view().offers[0])).rejects.toThrow('pairingRequired')
  expect(withoutPairing.view().rentals).toHaveLength(0)

  await consumer.market.request(consumer.view().offers[0])
  await vi.waitFor(() => expect(provider.view().rentals[0]?.rental.status).toBe('pending'))
  const [{ rental: pending }] = provider.view().rentals
  await provider.market.decide(pending.context.id, 'accept')
  await vi.waitFor(() => expect(consumer.view().rentals[0]?.rental.status).toBe('formed'))
  const id = pending.context.id
  const contract = contractOf(consumer.view().rentals[0].rental)
  if (!contract) throw new Error('Missing contract')
  expect(contract.consumer).toBe(rentPairing.root.did)

  expect(provider.market.agentStatus().state).toBe('off')
  expect(() => provider.market.configureAgent({ url: 'https://example.com', token: agentToken })).toThrow('invalidAgent')
  provider.market.configureAgent({ url: 'http://127.0.0.1:18787', token: agentToken })
  await vi.waitFor(() => expect(calls.some(call => call.method === 'POST' && call.path === '/v1/contracts')).toBe(true))
  const submitted = calls.find(call => call.path === '/v1/contracts')
  expect(submitted?.auth).toBe('Bearer ' + agentToken)
  expect(JSON.parse(submitted?.body ?? '{}')).toMatchObject({ context: { id, consumer: rentPairing.root.did } })
  // The evidence carries signatures only: no Room ID.
  expect(submitted?.body).not.toContain(room)
  await vi.waitFor(() => expect(provider.view().agent.state).toBe('ok'))

  const report = (fields: object) => ({
    id, consumer: contract.consumer, state: 'active', enforced: true, start: contract.start, end: contract.end, dailyLimit: 8,
    used: 3, usedToday: 3, day: '2026-12-06', remainingToday: 5, incomplete: false, ...fields,
  })
  summaries = [report({})]
  await vi.waitFor(() => expect(consumer.view().rentals[0].usage?.report).toMatchObject({ used: 3, remainingToday: 5, enforced: true }))
  expect(provider.view().rentals[0].usage?.report).toMatchObject({ used: 3 })
  // A report that restates other terms than the signed agreement is not signed or delivered.
  summaries = [report({ used: 7, usedToday: 7, remainingToday: 1, end: contract.end + 86_400_000 })]
  await new Promise(resolve => setTimeout(resolve, 200))
  expect(consumer.view().rentals[0].usage?.report).toMatchObject({ used: 3 })
  // A gap in the provider's log is shown as a lower bound, never as zero.
  summaries = [report({ used: 4, usedToday: 4, remainingToday: null, incomplete: true })]
  await vi.waitFor(() => expect(consumer.view().rentals[0].usage?.report).toMatchObject({ used: 4, remainingToday: null, incomplete: true }))

  const before = calls.length
  await provider.market.cancel(id)
  expect(calls.slice(before).some(call => call.path === '/v1/contracts/' + encodeURIComponent(id) + '/cancel')).toBe(true)
  summaries = [report({ state: 'cancelled', enforced: false, used: 4, usedToday: 4, remainingToday: null, incomplete: true })]
  await vi.waitFor(() => expect(consumer.view().rentals[0].usage?.report).toMatchObject({ state: 'cancelled', enforced: false }))
  const decoder = new TextDecoder()
  expect(link.frames.every(frame => !decoder.decode(frame.bytes).includes(agentToken))).toBe(true)
  expect(errors).not.toHaveBeenCalled()
}, 20_000)
