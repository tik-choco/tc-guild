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
import { acceptHybrid, acceptType, makeHybridOffer, newHybridKeys, readAccept, signAccept } from './hybridChannel'
import type { HybridAgreement, HybridKeys } from './hybridChannel'
import { hybridSuite } from './hybridOffer'
import type { HybridSuite } from './hybridOffer'
import type { HybridPeers } from './hybridPeers'
import { makePacket, makeProof, openPacket, readProof } from './privateChannel'
import { publicRoom } from './room'
import { decodeFrame, encodeFrame, fields, object, uuid } from './wire'

export type NetworkStatus = { state: 'joining' | 'joined' | 'offline'; peers: number }
type Session = { lease?: RoomLease; unsubscribe?: () => void }
/** Without `suite`, the channel uses P-256 only, because the peer is an older Guild. */
type Channel = { did: string; key: CryptoKey; suite?: HybridSuite; agreement?: HybridAgreement }
type Peer = { challenge: string; greetedBack?: boolean; refused?: boolean; channel?: Channel }
type Options = {
  signer: DidSigner
  /** DIDs that have proven support for the hybrid suite. They are never connected with P-256 only again. */
  hybridPeers: HybridPeers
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
  let keys: Promise<HybridKeys> | undefined
  let node: MistNode | undefined
  let session: Session | undefined
  let joining = false
  let disposed = false
  let inbox: Promise<void> = Promise.resolve()
  const report = () => options.changed({ state: joining ? 'joining' : node ? 'joined' : 'offline', peers: peers.size })
  const keyPair = () => keys ??= newHybridKeys().catch(error => { keys = undefined; throw error })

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

  /** One side of each pair encapsulates: the one with the greater peer ID. */
  const encapsulates = (from: string) => self > from

  /** Drops a P-256-only channel once its DID has proven hybrid support, here or in another tab. */
  function channelOf(peer: Peer) {
    if (peer.channel && !peer.channel.suite && options.hybridPeers.has(peer.channel.did)) peer.channel = undefined
    return peer.channel
  }

  function open(peer: Peer, channel: Channel, delegation?: DelegationV1) {
    peer.channel = channel
    options.connected(channel.did, delegation)
  }

  async function receiveSigned(from: string, peer: Peer, bytes: Uint8Array, type: unknown) {
    const own = await keyPair()
    const endpoints = { sender: from, recipient: self }
    if (type === acceptType) {
      if (encapsulates(from)) return
      const accepted = await readAccept(bytes, endpoints, peer.challenge, own, options.signer.did, nonces)
      if (!accepted || peers.get(from) !== peer) return
      const { did, key, agreement, delegation } = accepted
      if (peer.channel && (peer.channel.did !== did || peer.channel.agreement?.ciphertext === agreement.ciphertext)) return
      options.hybridPeers.add(did)
      open(peer, { did, key, suite: hybridSuite, agreement }, delegation)
      return
    }
    const proof = await readProof(bytes, endpoints, peer.challenge, own.ecdh.privateKey, nonces)
    if (!proof || peers.get(from) !== peer || (peer.channel && peer.channel.did !== proof.did)) return
    const { did, hybrid, delegation } = proof
    if (!hybrid) {
      if (peer.channel) return
      if (options.hybridPeers.has(did)) {
        if (!peer.refused) console.warn('TC Guild: refused a P-256-only connection from a peer known to support ' + hybridSuite)
        peer.refused = true
        return
      }
      open(peer, { did, key: proof.key }, delegation)
      return
    }
    // The peer offers a hybrid suite that this version does not know. Falling back to P-256 only would be a downgrade.
    if (hybrid === 'unsupported') return
    options.hybridPeers.add(did)
    peer.refused = false
    if (!encapsulates(from)) return
    const known = peer.channel?.agreement
    const renewed = known?.kem !== hybrid.kem || known.nonce !== hybrid.nonce || known.publicKey !== proof.publicKey
    const next = renewed
      ? await acceptHybrid(endpoints, { did, publicKey: proof.publicKey, offer: hybrid }, own, options.signer.did, peer.challenge)
      : undefined
    const agreement = next?.agreement ?? known
    if (!agreement) return
    const accept = await signAccept(options.signer, { sender: self, recipient: from }, agreement, options.delegation())
    if (peers.get(from) !== peer || !send(from, accept)) return
    if (next) open(peer, { did, key: next.key, suite: hybridSuite, agreement }, delegation)
  }

  async function receive(from: string, peer: Peer, bytes: Uint8Array) {
    if (peers.get(from) !== peer) return
    const value = decodeFrame(bytes)
    if (!object(value)) return
    if (value.kind === 'record') {
      await options.receiveRecord(bytes, value.type)
    } else if (fields(value, 'kind', 'nonce') && value.kind === 'challenge' && uuid(value.nonce)) {
      if (!peer.refused) {
        const own = await keyPair()
        const proof = await makeProof(options.signer, { sender: self, recipient: from }, value.nonce, own.ecdh.publicKey,
          options.delegation(), makeHybridOffer(own, peer.challenge))
        if (peers.get(from) !== peer) return
        send(from, proof)
      }
      // The remote connection callback may have fired after our first greeting. A peer that greets again has no channel,
      // so the side that encapsulates also asks for a fresh proof, to repeat or renew its answer.
      if (peer.channel ? peer.channel.suite && encapsulates(from) : !peer.greetedBack) {
        peer.greetedBack = true
        greet(from, peer)
      }
    } else if (value.kind === 'peer') {
      await receiveSigned(from, peer, bytes, value.type)
    } else if (value.kind === 'packet') {
      const channel = channelOf(peer)
      if (!channel) return
      const message = await openPacket(value, channel.key, { sender: from, recipient: self }, channel.did, options.signer.did, channel.suite)
      if (message && peers.get(from) === peer) await options.receivePrivate(message, channel.did)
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
    for (const [from, peer] of peers) if (!channelOf(peer)) greet(from, peer)
    announce(null)
    options.retryPrivate()
  }, 12_000)
  connect()

  return {
    publish: (record: RecordEnvelopeV2) => send(null, record),
    async sendPrivate(to: string, message: object) {
      let sent = false
      for (const [id, peer] of peers) {
        const channel = channelOf(peer)
        if (channel?.did !== to) continue
        const packet = await makePacket(channel.key, { sender: self, recipient: id }, options.signer, to, message, channel.suite)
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
