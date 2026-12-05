// Adapted from gdm-web-world's mistai room consumer and shared-node adapter.
import { createRoomConsumers, createSharedNodeScope, formatMistaiError, MESSAGES_EN, MESSAGES_JA } from '@tik-choco/mistai'
import type { ChatMessage, MistDelivery, MistNodeLike } from '@tik-choco/mistai'
import { roomIdFromBaseUrl } from '@tik-choco/mistai/llm-config'
import { acquireRoom, DELIVERY_RELIABLE, getNode, localNodeId, subscribeEvent } from './mistClient'
import type { Lang } from './offers'
import { roomIdValid } from './wire'

class AiNode implements MistNodeLike {
  private node?: Awaited<ReturnType<typeof getNode>>
  private handler?: Parameters<MistNodeLike['onEvent']>[0]
  private rooms = new Map<string, ReturnType<typeof acquireRoom>>()

  async init() {
    if (this.node) return
    this.node = await getNode()
    subscribeEvent((type, from, payload, room) => {
      if (this.rooms.has(room)) this.handler?.(type, from, payload, room)
    })
  }

  onEvent(handler: Parameters<MistNodeLike['onEvent']>[0]) { this.handler = handler }
  joinRoom(room: string) { return this.joinRoomAsync(room) }
  async joinRoomAsync(room: string) {
    let lease = this.rooms.get(room)
    if (!lease) {
      lease = acquireRoom(room)
      this.rooms.set(room, lease)
    }
    try { await lease.ready }
    catch (error) {
      if (this.rooms.get(room) === lease) this.leaveRoom(room)
      throw error
    }
  }

  leaveRoom(room?: string) {
    for (const id of room === undefined ? [...this.rooms.keys()] : [room]) {
      this.rooms.get(id)?.release()
      this.rooms.delete(id)
    }
  }

  sendMessage(to: string | null | undefined, payload: Uint8Array, delivery: MistDelivery = DELIVERY_RELIABLE, room?: string) {
    if (room && this.rooms.has(room) && this.node?.isRoomJoined(room)) this.node.sendMessage(to, payload, delivery, room)
  }
}

const scope = createSharedNodeScope(() => new AiNode())
const rooms = createRoomConsumers(() => scope(localNodeId()), { nodeIdStorageKey: 'tc-guild:ai-node-id' })

export async function tryChat(url: string, model: string, messages: ChatMessage[], lang: Lang, onDelta: (full: string) => void) {
  const room = roomIdFromBaseUrl(url)
  if (!roomIdValid(room)) throw new Error('invalidAiUrl')
  try {
    return await rooms.requestRoomChat(room, messages, { model: model || undefined, onDelta: (_delta, full) => onDelta(full) })
  } catch (error) {
    const fallback = lang === 'ja' ? 'AI ルームから応答がありませんでした。' : 'The AI room did not respond.'
    throw new Error(formatMistaiError(error, lang === 'ja' ? MESSAGES_JA : MESSAGES_EN, fallback), { cause: error })
  }
}
