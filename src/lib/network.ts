import {
  EVENT_ALL_CONNECTIONS_LOST, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW,
  EVENT_ROOM_JOIN_FAILED, EVENT_ROOM_LEFT,
} from '@tik-choco/mistlib-web'
import type { MistNode } from '@tik-choco/mistlib-web'
import type { DidSigner } from '@tik-choco/mistsign/agreement'
import { acquireRoom, DELIVERY_RELIABLE, localNodeId, subscribeEvent } from './mistClient'
import type { OfferRecord } from './offers'
import { makePacket, makeProof, newChannelKey, openPacket, readProof } from './privateChannel'
import { decodeFrame, encodeFrame, fields, object, uuid } from './wire'

export const publicRoom = 'tc-guild-v1'
export type NetworkStatus = { state: 'joining' | 'joined' | 'offline'; peers: number }
type Peer = { challenge: string; greetedBack?: boolean; channel?: { did: string; key: CryptoKey } }
type Options = {
  signer: DidSigner
  snapshot(): Iterable<OfferRecord>
  receiveOffer(value: unknown): Promise<void>
  receivePrivate(value: Record<string, unknown>, from: string): Promise<void>
  connected(did: string): void
  retryPrivate(): void
  changed(status: NetworkStatus): void
}

export function startNetwork(options: Options) {
  const peers = new Map<string, Peer>()
  const self = localNodeId()
  let keys: Promise<CryptoKeyPair> | undefined
  let node: MistNode | undefined
  let lease: ReturnType<typeof acquireRoom> | undefined
  let joining = false
  let disposed = false
  let inbox: Promise<void> = Promise.resolve()
  const report = () => options.changed({ state: joining ? 'joining' : node ? 'joined' : 'offline', peers: peers.size })
  const keyPair = () => keys ??= newChannelKey().catch(error => { keys = undefined; throw error })

  function send(to: string | null, value: unknown) {
    if (!node?.isRoomJoined(publicRoom)) return
    try { node.sendMessage(to, encodeFrame(value), DELIVERY_RELIABLE, publicRoom) }
    catch (error) { console.warn('TC Guild P2P send', error instanceof Error ? error.name : 'Error') }
  }

  function announce(to: string | null) {
    if (!peers.size) return
    for (const record of options.snapshot()) send(to, record)
  }

  function greet(to: string, peer: Peer) {
    send(to, { kind: 'challenge', nonce: peer.challenge })
  }

  function connect() {
    if (disposed || lease) return
    joining = true
    const held = acquireRoom(publicRoom)
    lease = held
    report()
    void held.ready.then(ready => {
      if (lease !== held) return
      node = ready
      joining = false
      for (const [from, peer] of peers) greet(from, peer)
      announce(null)
      report()
    }).catch(() => { if (lease === held) disconnect() })
  }

  function disconnect() {
    const held = lease
    lease = undefined
    node = undefined
    joining = false
    peers.clear()
    held?.release()
    if (!disposed) report()
  }

  async function receive(from: string, peer: Peer, value: unknown) {
    if (peers.get(from) !== peer || !object(value)) return
    if (value.kind === 'offer') {
      await options.receiveOffer(value)
    } else if (fields(value, 'kind', 'nonce') && value.kind === 'challenge' && uuid(value.nonce)) {
      const proof = await makeProof(options.signer, { sender: self, recipient: from }, value.nonce, (await keyPair()).publicKey)
      if (peers.get(from) !== peer) return
      send(from, proof)
      // The remote connection callback may have fired after our first greeting.
      if (!peer.channel && !peer.greetedBack) {
        peer.greetedBack = true
        greet(from, peer)
      }
    } else if (value.kind === 'peer-proof' && !peer.channel) {
      const proof = await readProof(value, { sender: from, recipient: self }, peer.challenge, (await keyPair()).privateKey)
      if (proof && peers.get(from) === peer) {
        peer.channel = proof
        options.connected(proof.did)
      }
    } else if (value.kind === 'packet' && peer.channel) {
      const message = await openPacket(value, peer.channel.key, { sender: from, recipient: self }, peer.channel.did, options.signer.did)
      if (message && peers.get(from) === peer) await options.receivePrivate(message, peer.channel.did)
    }
  }

  const unsubscribe = subscribeEvent((type, from, payload, room) => {
    if (room !== publicRoom || !lease) return
    if (type === EVENT_PEER_CONNECTED && uuid(from) && from !== self && !peers.has(from)) {
      const peer = { challenge: crypto.randomUUID() }
      peers.set(from, peer)
      greet(from, peer)
      announce(from)
      report()
    } else if (type === EVENT_PEER_DISCONNECTED) {
      if (peers.delete(from)) report()
    } else if (type === EVENT_ROOM_LEFT || type === EVENT_ROOM_JOIN_FAILED) {
      disconnect()
    } else if (type === EVENT_ALL_CONNECTIONS_LOST) {
      peers.clear()
      report()
    } else if (type === EVENT_RAW) {
      const peer = peers.get(from)
      const value = peer && decodeFrame(payload)
      if (peer && value) inbox = inbox.then(() => receive(from, peer, value)).catch(() => {})
    }
  })
  const timer = setInterval(() => {
    connect()
    if (!node) return
    for (const [from, peer] of peers) if (!peer.channel) greet(from, peer)
    announce(null)
    options.retryPrivate()
  }, 12_000)
  connect()

  return {
    publish: (record: OfferRecord) => send(null, record),
    async sendPrivate(to: string, message: object) {
      for (const [id, peer] of peers) {
        if (peer.channel?.did !== to) continue
        const packet = await makePacket(peer.channel.key, { sender: self, recipient: id }, options.signer, to, message)
        if (peers.get(id) === peer) send(id, packet)
      }
    },
    dispose() {
      disposed = true
      clearInterval(timer)
      unsubscribe()
      disconnect()
    },
  }
}
