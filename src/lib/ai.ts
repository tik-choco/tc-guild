import {
  ConsumerClient, createRoomConsumers, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW,
  formatMistaiError, MESSAGES_EN, MESSAGES_JA,
} from '@tik-choco/mistai'
import type { ChatMessage } from '@tik-choco/mistai'
import { createSharedMistaiNode } from '@tik-choco/mistseed/mistai'
import { currentNodeId } from '@tik-choco/mistseed/node'
import type { Lang } from './offers'
import { roomIdValid } from './wire'

function createNode(id: string) {
  return createSharedMistaiNode(id, { raw: EVENT_RAW, connected: EVENT_PEER_CONNECTED, disconnected: EVENT_PEER_DISCONNECTED })
}

export function configureAiSettings() {
  createRoomConsumers(createNode, { nodeId: currentNodeId() })
}

export function createTrialChat(roomId: string) {
  if (!roomIdValid(roomId)) throw new Error('invalidRoom')
  // A bare client keeps discovery in its own session. The settings consumer registers a catalog
  // status listener in createRoomConsumers; the trial never installs that listener or uses a store.
  const client = new ConsumerClient({
    createNode, nodeId: currentNodeId(), providerWaitTimeoutMs: 30_000, requestTimeoutMs: 120_000,
  })
  return {
    status: () => client.status,
    subscribe: (listener: Parameters<ConsumerClient['onStatusChange']>[0]) => client.onStatusChange(listener),
    connect: () => client.connect(roomId),
    async request(model: string, messages: ChatMessage[], lang: Lang, onDelta: (full: string) => void) {
      try {
        return await client.requestChat(roomId, messages, { model: model || undefined, onDelta: (_delta, full) => onDelta(full) })
      } catch (error) {
        const fallback = lang === 'ja' ? 'AI ルームから応答がありませんでした。' : 'The AI room did not respond.'
        throw new Error(formatMistaiError(error, lang === 'ja' ? MESSAGES_JA : MESSAGES_EN, fallback), { cause: error })
      }
    },
    close: () => client.disconnect(),
  }
}
