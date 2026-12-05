import { decode, encode, EVENT_RAW, getRoomConsumers } from '@tik-choco/mistai'
import type { MistNodeLike } from '@tik-choco/mistai'
import { createRoomProvider, emptyLlmConfig, LLM_CONFIG_KEY } from '@tik-choco/mistai/llm-config'
import { afterEach, expect, it, vi } from 'vitest'
import { configureAiSettings, createTrialChat } from './ai'

const transport = vi.hoisted(() => ({
  emit: undefined as Parameters<MistNodeLike['onEvent']>[0] | undefined,
  left: vi.fn(),
}))

vi.mock('@tik-choco/mistseed/node', () => ({ currentNodeId: () => 'consumer' }))
vi.mock('@tik-choco/mistseed/mistai', () => ({
  createSharedMistaiNode: (): MistNodeLike => ({
    async init() {},
    onEvent(handler) { transport.emit = handler },
    joinRoom() {},
    leaveRoom: transport.left,
    sendMessage(_to, bytes, _delivery, room) {
      const message = decode(bytes)
      if (message?.type === 'consumer_hello') {
        queueMicrotask(() => transport.emit?.(EVENT_RAW, 'provider', encode({
          v: 1, type: 'provider_hello', models: ['trial-model'], services: ['chat'],
        }), room))
      } else if (message?.type === 'llm_request') {
        queueMicrotask(() => transport.emit?.(EVENT_RAW, 'provider', encode({
          v: 1, type: 'llm_response_done', id: message.id, content: 'Trial response',
        }), room))
      }
    },
  }),
}))

afterEach(() => vi.unstubAllGlobals())

it('runs a trial with discovered models without reading or writing the shared configuration', async () => {
  const room = 'private-test-room'
  const config = emptyLlmConfig()
  createRoomProvider(config, { roomId: room })
  const before = JSON.stringify(config)
  const storage = {
    getItem: vi.fn((key: string) => key === LLM_CONFIG_KEY ? before : null),
    setItem: vi.fn(),
  }
  vi.stubGlobal('localStorage', storage)
  configureAiSettings()
  const shared = getRoomConsumers()
  const trial = createTrialChat(room)
  const status = vi.fn()
  const unsubscribe = trial.subscribe(status)
  try {
    await trial.connect()
    await vi.waitFor(() => expect(trial.status()).toMatchObject({ phase: 'connected', models: ['trial-model'] }))
    expect(status).toHaveBeenCalledWith(expect.objectContaining({ phase: 'connected' }))
    await expect(trial.request('trial-model', [{ role: 'user', content: 'Hello' }], 'en', vi.fn())).resolves.toBe('Trial response')
    expect(storage.getItem).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(getRoomConsumers()).toBe(shared)
  } finally {
    unsubscribe()
    trial.close()
  }
  expect(transport.left).toHaveBeenCalledOnce()
})
