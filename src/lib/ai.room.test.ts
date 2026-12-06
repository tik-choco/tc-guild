import { createRoomConsumers, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW, RoomProviderService } from '@tik-choco/mistai'
import type { MistNodeLike } from '@tik-choco/mistai'
import { createMemoryLlmConfigStore, createRoomProvider, emptyLlmConfig } from '@tik-choco/mistai/llm-config'
import { afterEach, expect, it, vi } from 'vitest'
import { createTrialChat } from './ai'

// An in-memory transport connects the real trial ConsumerClient to the real room provider.
const bus = vi.hoisted(() => {
  type Handler = Parameters<MistNodeLike['onEvent']>[0]
  type Member = { id: string; handler?: Handler }
  const rooms = new Map<string, Set<Member>>()
  return {
    // Event codes are arguments because hoisted code runs before the imports.
    node(id: string, events: { raw: number; connected: number; disconnected: number }): MistNodeLike {
      const member: Member = { id }
      let joined: string | undefined
      const emit = (to: Member, type: number, from: string, payload: unknown, room: string) =>
        queueMicrotask(() => to.handler?.(type, from, payload, room))
      return {
        async init() {},
        onEvent(handler) { member.handler = handler },
        joinRoom(room) {
          const members = rooms.get(room) ?? new Set<Member>()
          rooms.set(room, members)
          joined = room
          for (const other of members) {
            emit(other, events.connected, id, null, room)
            emit(member, events.connected, other.id, null, room)
          }
          members.add(member)
        },
        leaveRoom() {
          if (joined === undefined) return
          const members = rooms.get(joined)
          members?.delete(member)
          for (const other of members ?? []) emit(other, events.disconnected, id, null, joined)
          joined = undefined
        },
        sendMessage(to, bytes) {
          if (joined === undefined) return
          for (const other of rooms.get(joined) ?? []) {
            if (other !== member && (!to || other.id === to)) emit(other, events.raw, id, bytes.slice(), joined)
          }
        },
      }
    },
  }
})

vi.mock('@tik-choco/mistseed/node', () => ({ currentNodeId: () => 'consumer' }))
vi.mock('@tik-choco/mistseed/mistai', () => ({
  createSharedMistaiNode: (id: string, events: { raw: number; connected: number; disconnected: number }) => bus.node(id, events),
}))

afterEach(() => vi.unstubAllGlobals())

it('gets a reply from a model that a room provider serves from a mock LLM', async () => {
  const upstream = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(
    JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }),
    { headers: { 'content-type': 'application/json' } },
  ))
  vi.stubGlobal('fetch', upstream)
  const room = 'mock-llm-room'
  const config = emptyLlmConfig()
  config.providers.push({
    id: 'mock', label: 'Mock LLM', baseUrl: 'http://mock.invalid/v1', apiKey: '', enabled: true, models: ['mock-model'],
  })
  const { id } = createRoomProvider(config, { roomId: room })
  const events = { raw: EVENT_RAW, connected: EVENT_PEER_CONNECTED, disconnected: EVENT_PEER_DISCONNECTED }
  const provider = new RoomProviderService({
    config,
    roomProvide: { [id]: { enabled: true, shared: [{ providerId: 'mock', model: 'mock-model' }] } },
    consumers: createRoomConsumers(node => bus.node(node, events), { nodeId: 'provider', store: createMemoryLlmConfigStore() }),
  })
  const trial = createTrialChat(room)
  try {
    await vi.waitFor(() => expect(provider.states[id]?.status).toBe('connected'))
    await trial.connect()
    await vi.waitFor(() => expect(trial.status()).toMatchObject({ phase: 'connected', models: ['mock-model'] }))

    const delta = vi.fn()
    await expect(trial.request('mock-model', [{ role: 'user', content: 'Hello' }], 'en', delta)).resolves.toBe('ok')
    expect(delta).toHaveBeenLastCalledWith('ok')
    expect(upstream).toHaveBeenCalledOnce()
    const [url, init] = upstream.mock.calls[0]
    expect(url).toBe('http://mock.invalid/v1/chat/completions')
    const body = JSON.parse(String(init.body))
    expect(body).toMatchObject({ model: 'mock-model', messages: [{ role: 'user', content: 'Hello' }] })
    expect(body).not.toHaveProperty('reasoning_effort')

    // A model the provider does not share is rejected before reaching the upstream.
    await expect(trial.request('private-model', [{ role: 'user', content: 'Hello' }], 'en', vi.fn())).rejects.toThrow()
    expect(upstream).toHaveBeenCalledOnce()
  } finally {
    trial.close()
    provider.destroy()
  }
})
