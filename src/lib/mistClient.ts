// One MistNode owns the WASM event callback. Room leases follow gdm-web-world.
import { MistNode, DELIVERY_RELIABLE } from '@tik-choco/mistlib-web'

export const localNodeId = () => nodeId ??= crypto.randomUUID()
let nodeId: string | undefined
let initializing: Promise<MistNode> | undefined
type Listener = (type: number, from: string, payload: unknown, room: string) => void
const listeners = new Set<Listener>()

export function getNode() {
  return initializing ??= (async () => {
    const node = new MistNode(localNodeId(), {
      signaling: {
        mode: 'nostr_auto',
        nostr: {
          relays: [], discoveryKind: 25049, messageKind: 25050, ttlSeconds: 600,
          inviteSalt: 'tik-choco-v1', inviteCode: 'tik-choco-public-v1',
        },
      },
    })
    await node.init()
    node.onEvent((type, from, payload, room) => {
      for (const listener of listeners) listener(type, from, payload, room)
    })
    return node
  })().catch(error => { initializing = undefined; throw error })
}

export function subscribeEvent(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

type Room = { refs: number; ready: Promise<MistNode> }
const rooms = new Map<string, Room>()

export function acquireRoom(id: string) {
  let entry = rooms.get(id)
  if (!entry) {
    entry = { refs: 0, ready: getNode().then(async node => {
      if (!node.isRoomJoined(id)) await node.joinRoomAsync(id)
      return node
    }) }
    rooms.set(id, entry)
  }

  const room = entry
  room.refs++
  let released = false
  return {
    ready: room.ready,
    release() {
      if (released) return
      released = true
      room.refs--
      function clear(node?: MistNode) {
        if (room.refs || rooms.get(id) !== room) return
        rooms.delete(id)
        if (node?.isRoomJoined(id)) node.leaveRoom(id)
      }
      void room.ready.then(clear, () => clear()).catch(() => {})
    },
  }
}

export { DELIVERY_RELIABLE }
