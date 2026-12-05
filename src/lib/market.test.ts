import { createDidIdentity, didSignerFromIdentity } from '@tik-choco/mistseed/identity/core'
import { EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from '@tik-choco/mistlib-web'
import { afterEach, expect, it, vi } from 'vitest'
import { openMarket } from './market'
import type { Market } from './market'
import type { OfferInput } from './offers'
import { decodeFrame } from './wire'

type Listener = (type: number, from: string, bytes: unknown, room: string) => void
const link = vi.hoisted(() => {
  const peers = new Map<string, Listener>()
  const frames: { to: string | null; bytes: Uint8Array }[] = []
  let opening: string
  return {
    peers,
    frames,
    next() { opening = crypto.randomUUID(); return opening },
    current: () => opening,
  }
})

vi.mock('./mistClient', () => ({
  localNodeId: link.current,
  DELIVERY_RELIABLE: 0,
  subscribeEvent(listener: Listener) {
    const id = link.current()
    link.peers.set(id, listener)
    return () => { link.peers.delete(id) }
  },
  acquireRoom(room: string) {
    const from = link.current()
    return {
      ready: Promise.resolve({
        isRoomJoined: () => true,
        sendMessage(to: string | null, bytes: Uint8Array) {
          link.frames.push({ to, bytes })
          for (const [id, peer] of link.peers) {
            if (id !== from && (to === null || to === id)) peer(EVENT_RAW, from, bytes, room)
          }
        },
      }),
      release() {},
    }
  },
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
  vi.unstubAllGlobals()
})

it('retries an offline request, then delivers the room only to the contracting consumer', async () => {
  const [sell, rent, other] = await Promise.all([makeSigner(), makeSigner(), makeSigner()])
  const providerStorage = new MemoryStorage()
  const consumerStorage = new MemoryStorage()
  const strangerStorage = new MemoryStorage()
  const errors = vi.fn()

  async function start(signer: Awaited<ReturnType<typeof makeSigner>>, storage: MemoryStorage) {
    vi.stubGlobal('localStorage', storage)
    const id = link.next()
    type View = Parameters<Parameters<typeof openMarket>[1]>[0]
    let view!: View
    const market = await openMarket(signer, next => { view = next }, errors)
    open.add(market)
    for (const [peer, listener] of link.peers) {
      if (peer === id) continue
      listener(EVENT_PEER_CONNECTED, id, undefined, 'tc-guild-v1')
      link.peers.get(id)?.(EVENT_PEER_CONNECTED, peer, undefined, 'tc-guild-v1')
    }
    return {
      id,
      market,
      view: () => view,
      close() {
        market.dispose()
        open.delete(market)
        for (const listener of link.peers.values()) listener(EVENT_PEER_DISCONNECTED, id, undefined, 'tc-guild-v1')
      },
    }
  }

  const first = await start(sell, providerStorage)
  const consumer = await start(rent, consumerStorage)
  const observer = await start(other, strangerStorage)
  const input: OfferInput = {
    title: 'Network QA', description: 'Trial over a local test channel', models: [{ name: 'test-model', description: '' }],
    terms: { durationDays: 2, dailyLimit: 8, notes: '' }, tags: ['chat'], lang: 'en',
  }
  const room = 'qa-private-room'
  const key = await first.market.save(input, 'test provider', room)
  await vi.waitFor(() => expect(consumer.view().offers).toHaveLength(1))
  first.close()
  await consumer.market.request(consumer.view().offers[0])
  expect(consumer.view().rentals[0].rental.status).toBe('pending')
  expect(observer.view().rentals).toHaveLength(0)

  const provider = await start(sell, providerStorage)
  await vi.waitFor(() => expect(provider.view().rentals[0]?.rental.status).toBe('pending'))
  const [{ rental }] = provider.view().rentals
  await provider.market.decide(rental.context.id, 'accept')
  await vi.waitFor(() => expect(consumer.view().rentals[0]).toMatchObject({ rental: { status: 'formed' }, roomId: room }))
  expect(observer.view().rentals).toHaveLength(0)
  expect([...strangerStorage.values.values()].join('')).not.toContain(room)

  const decoder = new TextDecoder()
  expect(link.frames.some(frame => frame.to === consumer.id
    && (decodeFrame(frame.bytes) as { kind?: string })?.kind === 'packet')).toBe(true)
  expect(link.frames.every(frame => !decoder.decode(frame.bytes).includes(room))).toBe(true)
  expect(link.frames.filter(frame => frame.to === null)
    .every(frame => (decodeFrame(frame.bytes) as { kind?: string })?.kind === 'offer')).toBe(true)

  await provider.market.remove(key)
  await vi.waitFor(() => expect(consumer.view().offers).toHaveLength(0))
  consumer.close()
  const restored = await start(rent, consumerStorage)
  expect(restored.view().rentals[0]).toMatchObject({ rental: { status: 'formed' }, roomId: room })
  expect(errors).not.toHaveBeenCalled()
})
