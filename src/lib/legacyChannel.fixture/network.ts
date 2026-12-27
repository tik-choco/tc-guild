// Frozen copy of src/lib/network.ts at d831cf2, before the hybrid key agreement. Compatibility tests run it as the older version.
// Only the paths of shared modules differ. Do not update it with the current code.
import { createNonceCache } from '@tik-choco/mistseed/envelope'
import { acquireRoom, currentNodeId, ensureNode, subscribeRoom, toBytes } from '@tik-choco/mistseed/node'
import type { DelegationV1, RecordEnvelopeV2 } from '@tik-choco/mistseed/envelope'
import type { RoomLease } from '@tik-choco/mistseed/node'
import {
  DELIVERY_RELIABLE, EVENT_ALL_CONNECTIONS_LOST, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW,
  EVENT_ROOM_JOIN_FAILED, EVENT_ROOM_LEFT,
} from '@tik-choco/mistlib-web'
import type { MistNode } from '@tik-choco/mistlib-web'
import type { DidSigner } from '@tik-choco/mistsign/agreement'
import { makePacket, makeProof, newChannelKey, openPacket, readProof } from './privateChannel'
import { publicRoom } from '../room'
import { decodeFrame, encodeFrame, fields, object, uuid } from '../wire'

export type NetworkStatus = { state: 'joining' | 'joined' | 'offline'; peers: number }
type Session = { lease?: RoomLease; unsubscribe?: () => void }
type Peer = { challenge: string; greetedBack?: boolean; channel?: { did: string; key: CryptoKey } }
type Options = {
  signer: DidSigner
  snapshot(): Iterable<RecordEnvelopeV2>
  receiveRecord(value: Uint8Array, type: unknown): Promise<void>
  receivePrivate(value: Record<string, unknown>, from: string): Promise<void>
  delegation(): DelegationV1 | undefined
  connected(did: string, delegation?: DelegationV1): void
  retryPrivate(): void
  changed(status: NetworkStatus): void
}

export function startNetwork(options: Options) {
  const peers = new Map<string, Peer>()
  const self = currentNodeId()
  const nonces = createNonceCache()
  let keys: Promise<CryptoKeyPair> | undefined
  let node: MistNode | undefined
  let session: Session | undefined
  let joining = false
  let disposed = false
  let inbox: Promise<void> = Promise.resolve()
  const report = () => options.changed({ state: joining ? 'joining' : node ? 'joined' : 'offline', peers: peers.size })
  const keyPair = () => keys ??= newChannelKey().catch(error => { keys = undefined; throw error })

  function send(to: string | null, value: unknown) {
    if (!node?.isRoomJoined(publicRoom)) return false
    try {
      node.sendMessage(to, encodeFrame(value), DELIVERY_RELIABLE, publicRoom)
      return true
    }
    catch (error) { console.warn('TC Guild P2P send', error instanceof Error ? error.name : 'Error') }
    return false
  }

  function announce(to: string | null) {
    if (!peers.size) return
    for (const record of options.snapshot()) send(to, record)
  }

  function greet(to: string, peer: Peer) {
    send(to, { kind: 'challenge', nonce: peer.challenge })
  }

  function connect() {
    if (disposed || session) return
    joining = true
    const active: Session = {}
    session = active
    report()
    void ensureNode().then(async ready => {
      if (session !== active) return
      node = ready
      active.unsubscribe = subscribeRoom(publicRoom, onEvent)
      const lease = acquireRoom(publicRoom)
      if (session !== active) { lease.release(); return }
      active.lease = lease
      await lease.ready
      if (session !== active) return
      joining = false
      for (const [from, peer] of peers) greet(from, peer)
      announce(null)
      report()
    }).catch(() => { if (session === active) disconnect() })
  }

  function disconnect() {
    const active = session
    session = undefined
    node = undefined
    joining = false
    peers.clear()
    active?.unsubscribe?.()
    active?.lease?.release()
    if (!disposed) report()
  }

  async function receive(from: string, peer: Peer, bytes: Uint8Array) {
    if (peers.get(from) !== peer) return
    const value = decodeFrame(bytes)
    if (!object(value)) return
    if (value.kind === 'record') {
      await options.receiveRecord(bytes, value.type)
    } else if (fields(value, 'kind', 'nonce') && value.kind === 'challenge' && uuid(value.nonce)) {
      const proof = await makeProof(options.signer, { sender: self, recipient: from }, value.nonce, (await keyPair()).publicKey, options.delegation())
      if (peers.get(from) !== peer) return
      send(from, proof)
      // The remote connection callback may have fired after our first greeting.
      if (!peer.channel && !peer.greetedBack) {
        peer.greetedBack = true
        greet(from, peer)
      }
    } else if (value.kind === 'peer' && !peer.channel) {
      const proof = await readProof(bytes, { sender: from, recipient: self }, peer.challenge, (await keyPair()).privateKey, nonces)
      if (proof && peers.get(from) === peer) {
        peer.channel = proof
        options.connected(proof.did, proof.delegation)
      }
    } else if (value.kind === 'packet' && peer.channel) {
      const message = await openPacket(value, peer.channel.key, { sender: from, recipient: self }, peer.channel.did, options.signer.did)
      if (message && peers.get(from) === peer) await options.receivePrivate(message, peer.channel.did)
    }
  }

  function onEvent(type: number, from: string, payload: unknown) {
    if (!session) return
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
      const bytes = peer && toBytes(payload)
      if (peer && bytes) inbox = inbox.then(() => receive(from, peer, bytes)).catch(() => {})
    }
  }
  const timer = setInterval(() => {
    if (!joining && node && !node.isRoomJoined(publicRoom)) disconnect()
    connect()
    if (!node || joining) return
    for (const [from, peer] of peers) if (!peer.channel) greet(from, peer)
    announce(null)
    options.retryPrivate()
  }, 12_000)
  connect()

  return {
    publish: (record: RecordEnvelopeV2) => send(null, record),
    async sendPrivate(to: string, message: object) {
      let sent = false
      for (const [id, peer] of peers) {
        if (peer.channel?.did !== to) continue
        const packet = await makePacket(peer.channel.key, { sender: self, recipient: id }, options.signer, to, message)
        if (peers.get(id) === peer && send(id, packet)) sent = true
      }
      return sent
    },
    dispose() {
      disposed = true
      clearInterval(timer)
      disconnect()
    },
  }
}
