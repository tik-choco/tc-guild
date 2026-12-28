import { envelopeSigningString } from '@tik-choco/mistseed/envelope'
import { signStringWithDidIdentity } from '@tik-choco/mistseed/identity/core'
import { EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from '@tik-choco/mistlib-web'
import type { DidSigner } from '@tik-choco/mistsign/agreement'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acceptType } from './hybridChannel'
import { hybridField, hybridSuite } from './hybridOffer'
import { openHybridPeers } from './hybridPeers'
import { startNetwork as startLegacyNetwork } from './legacyChannel.fixture/network'
import { startNetwork } from './network'
import { makeSigner } from './testkit'
import { decodeFrame, encodeFrame } from './wire'

type Listener = (type: number, from: string, bytes: unknown) => void
type Value = Record<string, unknown> & { body: Record<string, unknown> }
type Frame = { from: string; to: string | null; value: Value }

// Replaces only the transport. Both versions of the handshake run in full.
const link = vi.hoisted(() => {
  /** Returns what arrives: the same or an altered value, or undefined to drop the frame. */
  const untouched = (frame: { value: unknown }): unknown | Promise<unknown> => frame.value
  return { opening: '', peers: new Map<string, unknown>(), frames: [] as unknown[], onPath: untouched, untouched }
})
const listeners = link.peers as Map<string, Listener>
const frames = link.frames as Frame[]

vi.mock('@tik-choco/mistseed/node', () => ({
  currentNodeId: () => link.opening,
  subscribeRoom(_room: string, listener: Listener) {
    const id = link.opening
    listeners.set(id, listener)
    return () => { listeners.delete(id) }
  },
  acquireRoom: () => ({ ready: Promise.resolve(), release() {} }),
  async ensureNode() {
    const from = link.opening
    let queue = Promise.resolve()
    return {
      isRoomJoined: () => true,
      sendMessage(to: string | null, bytes: Uint8Array) {
        const frame = { from, to, value: decodeFrame(bytes) as Value }
        frames.push(frame)
        queue = queue.then(async () => {
          const arriving = await link.onPath(frame)
          if (arriving !== undefined && to) listeners.get(to)?.(EVENT_RAW, from, encodeFrame(arriving))
        })
      },
    }
  },
  toBytes: (bytes: Uint8Array) => bytes,
}))

const low = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const high = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const other = (id: string) => id === low ? high : low
const running = new Set<{ dispose(): void }>()

class MemoryStorage {
  readonly values = new Map<string, string>()
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

async function start(id: string, signer: DidSigner, { legacy = false, storage = new MemoryStorage() } = {}) {
  link.opening = id
  const received: unknown[] = []
  const connected: string[] = []
  let state = ''
  const options = {
    signer, snapshot: () => [], receiveRecord: async () => {}, retryPrivate() {}, delegation: () => undefined,
    receivePrivate: async (message: unknown, from: string) => { received.push({ message, from }) },
    connected: (did: string) => { connected.push(did) },
    changed: (status: { state: string }) => { state = status.state },
  }
  const hybridPeers = openHybridPeers(storage, 'pins:')
  const network = legacy ? startLegacyNetwork(options) : startNetwork({ ...options, hybridPeers })
  running.add(network)
  await vi.waitFor(() => expect(state).toBe('joined'))
  return { id, signer, network, received, connected, storage, hybridPeers }
}
type Node = Awaited<ReturnType<typeof start>>

const meet = (at: string, peer: string) => listeners.get(at)?.(EVENT_PEER_CONNECTED, peer, undefined)
const leave = (at: string, peer: string) => listeners.get(at)?.(EVENT_PEER_DISCONNECTED, peer, undefined)
const settle = () => new Promise(resolve => setTimeout(resolve, 150))
const ofType = (type: string) => frames.filter(frame => frame.value.type === type)

async function exchange(from: Node, to: Node, text: string) {
  const message = { kind: 'room', text }
  expect(await from.network.sendPrivate(to.signer.did, message)).toBe(true)
  await vi.waitFor(() => expect(to.received).toContainEqual({ message, from: from.signer.did }))
}

const pair = async () => Promise.all([makeSigner(), makeSigner()])
const change = (text: string) => (text.startsWith('A') ? 'B' : 'A') + text.slice(1)
async function resign(signer: DidSigner, value: Value) {
  return { ...value, signature: await signStringWithDidIdentity(signer, envelopeSigningString(value)) }
}

const warn = vi.spyOn(console, 'warn')
beforeEach(() => {
  // The retry timer is driven by hand. Everything else runs in real time.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  warn.mockReset().mockImplementation(() => {})
})
afterEach(() => {
  for (const network of running) network.dispose()
  running.clear()
  listeners.clear()
  frames.length = 0
  link.onPath = link.untouched
  vi.useRealTimers()
})
const retry = () => vi.advanceTimersByTime(12_000)

// Each case runs with both peer ID orders, because the order decides which side encapsulates.
describe.each([['lower', low], ['greater', high]])('a node with the %s peer ID', (_order, id) => {
  it('connects two current nodes with the hybrid suite', async () => {
    const [one, two] = await pair()
    const a = await start(id, one)
    const b = await start(other(id), two)
    meet(a.id, b.id)
    meet(b.id, a.id)
    await vi.waitFor(() => expect([a.connected, b.connected]).toEqual([[two.did], [one.did]]))
    await exchange(a, b, 'first')
    await exchange(b, a, 'second')
    expect(a.hybridPeers.has(two.did) && b.hybridPeers.has(one.did)).toBe(true)
    expect(ofType(acceptType).every(frame => frame.from === high && frame.value.body.suite === hybridSuite)).toBe(true)
    // Greetings that cross on the way neither replace the channel nor continue without end.
    await settle()
    const count = frames.length
    await settle()
    expect(frames).toHaveLength(count)
    expect([a.connected.length, b.connected.length]).toEqual([1, 1])
    expect(new Set(ofType(acceptType).map(frame => frame.value.body.ciphertext)).size).toBe(1)
  })

  it('connects to an older node with P-256 only', async () => {
    const [one, two] = await pair()
    const current = await start(id, one)
    const older = await start(other(id), two, { legacy: true })
    meet(current.id, older.id)
    meet(older.id, current.id)
    await vi.waitFor(() => expect([current.connected, older.connected]).toEqual([[two.did], [one.did]]))
    await exchange(current, older, 'to the older node')
    await exchange(older, current, 'from the older node')
    expect(ofType(acceptType)).toHaveLength(0)
    expect(current.storage.values.size).toBe(0)
  })

  it('refuses an older version of a peer that has proven hybrid support, also after a restart', async () => {
    const [one, two] = await pair()
    const a = await start(id, one)
    const b = await start(other(id), two)
    meet(a.id, b.id)
    meet(b.id, a.id)
    await vi.waitFor(() => expect(a.connected).toEqual([two.did]))
    b.network.dispose()
    leave(a.id, b.id)

    const older = await start(other(id), two, { legacy: true })
    meet(a.id, older.id)
    meet(older.id, a.id)
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce())
    retry()
    await settle()
    expect(a.connected).toEqual([two.did])
    expect(await a.network.sendPrivate(two.did, { kind: 'room' })).toBe(false)
    await older.network.sendPrivate(one.did, { kind: 'room' })
    a.network.dispose()
    leave(older.id, a.id)

    const restarted = await start(id, one, { storage: a.storage })
    meet(restarted.id, older.id)
    meet(older.id, restarted.id)
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2))
    expect(restarted.connected).toEqual([])
    expect(await restarted.network.sendPrivate(two.did, { kind: 'room' })).toBe(false)
    expect([a.received, restarted.received]).toEqual([[], []])

    // The refusal ends as soon as the peer is updated.
    older.network.dispose()
    const updated = await start(other(id), two)
    meet(updated.id, restarted.id)
    retry()
    await vi.waitFor(() => expect(restarted.connected).toEqual([two.did]))
    await exchange(updated, restarted, 'updated')
  })

  /** Restarts the node with this storage and expects it to refuse an older version of `peer`. */
  async function expectRefusal(own: DidSigner, peer: DidSigner, storage: MemoryStorage) {
    const restarted = await start(id, own, { storage })
    const older = await start(other(id), peer, { legacy: true })
    meet(restarted.id, older.id)
    meet(older.id, restarted.id)
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce())
    retry()
    await settle()
    expect(restarted.connected).toEqual([])
    expect(await restarted.network.sendPrivate(peer.did, { kind: 'room' })).toBe(false)
    await older.network.sendPrivate(own.did, { kind: 'room' })
    await settle()
    expect(restarted.received).toEqual([])
  }

  it('refuses a peer after a restart when another tab stored its own peer at the same time', async () => {
    const [one, two] = await pair()
    const storage = new MemoryStorage()
    // The other tab read the storage before this one wrote to it, and writes afterwards.
    const before = new Map(storage.values)
    const tab = openHybridPeers({
      getItem: key => before.get(key) ?? null, setItem: (key, value) => { storage.setItem(key, value) },
    }, 'pins:')
    const a = await start(id, one, { storage })
    const b = await start(other(id), two)
    meet(a.id, b.id)
    meet(b.id, a.id)
    await vi.waitFor(() => expect(a.connected).toEqual([two.did]))
    tab.add('did:key:dummy')
    expect(openHybridPeers(storage, 'pins:').has('did:key:dummy')).toBe(true)
    a.network.dispose()
    b.network.dispose()
    await expectRefusal(one, two, storage)
  })

  it('refuses the oldest peer of an earlier list after a restart, with more than 4,096 others', async () => {
    const [one, two] = await pair()
    const storage = new MemoryStorage()
    const others = Array.from({ length: 4200 }, (_, index) => 'did:key:dummy-' + index)
    storage.setItem('pins:hybrid-peers', JSON.stringify({ version: 1, suite: hybridSuite, peers: [two.did, ...others.slice(0, 4090)] }))
    const peers = openHybridPeers(storage, 'pins:')
    for (const did of others.slice(4090)) peers.add(did)
    await expectRefusal(one, two, storage)
  })

  it('stops using an open P-256 channel once its DID proves hybrid support elsewhere', async () => {
    const [one, two] = await pair()
    const current = await start(id, one)
    const older = await start(other(id), two, { legacy: true })
    meet(current.id, older.id)
    meet(older.id, current.id)
    await vi.waitFor(() => expect([current.connected.length, older.connected.length]).toEqual([1, 1]))
    openHybridPeers(current.storage, 'pins:').add(two.did) // As another tab would.
    expect(await current.network.sendPrivate(two.did, { kind: 'room' })).toBe(false)
    await older.network.sendPrivate(one.did, { kind: 'room' })
    await settle()
    expect(current.received).toEqual([])
  })

  it('does not fall back on first contact when the hybrid offer is removed on the way', async () => {
    const [one, two] = await pair()
    link.onPath = ({ value }) => {
      const rest = { ...value as Value }
      delete rest[hybridField]
      return rest
    }
    const a = await start(id, one)
    const b = await start(other(id), two)
    meet(a.id, b.id)
    meet(b.id, a.id)
    await vi.waitFor(() => expect(ofType('tc-guild:channel-proof').length).toBeGreaterThan(1))
    await settle()
    expect([a.connected, b.connected]).toEqual([[], []])
    expect(await a.network.sendPrivate(two.did, { kind: 'room' })).toBe(false)
  })

  it.each([
    ['a newer version', { version: 3 }], ['an unknown suite', { suite: 'p256-other' }], ['a short ML-KEM key', { kem: 'AAAA' }],
  ])('does not fall back when a peer signs an offer with %s', async (_case, fault) => {
    const [one, two] = await pair()
    link.onPath = ({ value: seen }) => {
      const value = seen as Value
      // The peer's own answer to a valid offer would open a hybrid channel, so only its proofs arrive.
      if (value.type === acceptType) return
      return value.fromId === two.did && value[hybridField]
        ? resign(two, { ...value, [hybridField]: { ...value[hybridField] as object, ...fault } }) : value
    }
    const a = await start(id, one)
    const b = await start(other(id), two)
    meet(a.id, b.id)
    meet(b.id, a.id)
    await vi.waitFor(() => expect(ofType('tc-guild:channel-proof').length).toBeGreaterThan(1))
    await settle()
    expect(a.connected).toEqual([])
  })

  it('opens a new channel when only one side lost the connection', async () => {
    const [one, two] = await pair()
    const a = await start(id, one)
    const b = await start(other(id), two)
    meet(a.id, b.id)
    meet(b.id, a.id)
    await vi.waitFor(() => expect([a.connected.length, b.connected.length]).toEqual([1, 1]))
    await settle()
    leave(a.id, b.id)
    meet(a.id, b.id)
    await vi.waitFor(() => expect([a.connected.length, b.connected.length]).toEqual([2, 2]))
    await exchange(a, b, 'again')
    await exchange(b, a, 'and back')
  })
})

describe('the answer that carries the ML-KEM ciphertext', () => {
  it.each(['ciphertext', 'key', 'confirm', 'nonce', 'suite', 'version'])('is refused when its %s changes', async field => {
    for (const signed of [false, true]) {
      const [one, two] = await pair()
      link.onPath = ({ value: seen }) => {
        const value = seen as Value
        if (value.type !== acceptType) return value
        const before = value.body[field]
        const after = field === 'version' ? 1 : field === 'nonce' ? crypto.randomUUID() : change(before as string)
        const altered = { ...value, body: { ...value.body, [field]: after } }
        // Even with a valid signature, the key confirmation covers every value.
        return signed ? resign(two, altered) : altered
      }
      const a = await start(low, one)
      const b = await start(high, two)
      meet(a.id, b.id)
      meet(b.id, a.id)
      await vi.waitFor(() => expect(ofType(acceptType).length).toBeGreaterThan(0))
      await settle()
      expect(a.connected).toEqual([])
      expect(await a.network.sendPrivate(two.did, { kind: 'room' })).toBe(false)
      a.network.dispose()
      b.network.dispose()
      frames.length = 0
    }
  })

  it('is sent again when it was lost', async () => {
    const [one, two] = await pair()
    link.onPath = ({ value }) => (value as Value).type === acceptType ? undefined : value
    const a = await start(low, one)
    const b = await start(high, two)
    meet(a.id, b.id)
    meet(b.id, a.id)
    await vi.waitFor(() => expect(b.connected).toEqual([one.did]))
    await settle()
    expect(a.connected).toEqual([])
    link.onPath = link.untouched
    retry()
    await vi.waitFor(() => expect(a.connected).toEqual([two.did]))
    await exchange(a, b, 'recovered')
    await exchange(b, a, 'and back')
    expect(b.connected).toEqual([one.did])
  })
})

it('refuses an ML-KEM key that was replaced on the way', async () => {
  const [one, two] = await pair()
  link.onPath = ({ value: seen }) => {
    const value = seen as Value
    const offer = value[hybridField] as { kem: string } | undefined
    return offer ? { ...value, [hybridField]: { ...offer, kem: change(offer.kem) } } : value
  }
  const a = await start(low, one)
  const b = await start(high, two)
  meet(a.id, b.id)
  meet(b.id, a.id)
  await vi.waitFor(() => expect(ofType('tc-guild:channel-proof').length).toBeGreaterThan(1))
  await settle()
  expect([a.connected, b.connected, ofType(acceptType)]).toEqual([[], [], []])
})

it('drops an altered packet on a hybrid channel', async () => {
  const [one, two] = await pair()
  const a = await start(low, one)
  const b = await start(high, two)
  meet(a.id, b.id)
  meet(b.id, a.id)
  await vi.waitFor(() => expect([a.connected.length, b.connected.length]).toEqual([1, 1]))
  link.onPath = ({ value }) => {
    const packet = value as unknown as { kind: string; data: string }
    return packet.kind === 'packet' ? { ...packet, data: change(packet.data) } : value
  }
  await a.network.sendPrivate(two.did, { kind: 'room', text: 'altered' })
  await settle()
  expect(b.received).toEqual([])
  link.onPath = link.untouched
  await exchange(a, b, 'intact')
})
