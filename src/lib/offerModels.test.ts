import { createMemoryLlmConfigStore, createRoomProvider, emptyLlmConfig, patchProvider, roomIdFromBaseUrl } from '@tik-choco/mistai/llm-config'
import type { LlmLocalSettings } from '@tik-choco/mistai/preact'
import { describe, expect, it, vi } from 'vitest'
import { createOfferModelCatalog, offerModelSources, provideOfferModels, refsToProvide, roomForOfferModels } from './offerModels'

const ref = { providerId: 'http', model: 'model-1' }
const selected = { name: ref.model, ref }

function configWithHttp(models?: string[]) {
  return { ...emptyLlmConfig(), providers: [{ id: ref.providerId, label: 'HTTP', baseUrl: 'https://api.example.test/v1', apiKey: 'test-key', models }] }
}

describe('offer model selection', () => {
  it('discovers an HTTP-only connection without persisting the catalog', async () => {
    const config = configWithHttp()
    const catalog = createOfferModelCatalog(config, async () => [ref.model])
    await catalog.refresh(ref.providerId)

    const sources = offerModelSources(catalog.store.get()!, {})
    expect(sources).toEqual([{ id: ref.providerId, label: 'HTTP', models: [ref.model] }])
    expect(roomForOfferModels(sources, [selected], '')).toBeUndefined()
    expect(refsToProvide(sources, [selected])).toEqual([ref])
    expect(config.providers[0].models).toBeUndefined()
  })

  it('uses the Room ID for offered and discovered Room models', () => {
    const config = configWithHttp([ref.model])
    const own = createRoomProvider(config, { roomId: 'own-room' }).id
    const remote = createRoomProvider(config, { roomId: 'connected-room' }).id
    patchProvider(config, remote, { models: ['remote-model'] })
    const other = createRoomProvider(config, { roomId: 'disabled-room' }).id
    patchProvider(config, other, { enabled: false, models: ['disabled-model'] })
    const sources = offerModelSources(config, { [own]: { enabled: true, shared: [ref, { ...ref, model: 'pinned-model' }] } })
    expect(sources.map(source => [source.id, source.models])).toEqual([
      [ref.providerId, [ref.model]], [own, [ref.model, 'pinned-model']], [remote, ['remote-model']],
    ])
    expect(roomForOfferModels(sources, [selected], '')?.id).toBe('own-room')
    const fromOwn = { name: 'pinned-model', ref: { providerId: own, model: 'pinned-model' } }
    expect(roomForOfferModels(sources, [selected, fromOwn], '')?.id).toBe('own-room')
    const fromRemote = { name: 'remote-model', ref: { providerId: remote, model: 'remote-model' } }
    expect(roomForOfferModels(sources, [fromRemote], '')?.id).toBe('connected-room')
    expect(roomForOfferModels(sources, [selected, fromRemote], '')).toBeUndefined()
    expect(refsToProvide(sources, [selected, fromRemote])).toBeUndefined()
  })

  it('writes a Room connection and its share list only when providing is confirmed', async () => {
    const sharedStore = createMemoryLlmConfigStore(configWithHttp())
    const writeShared = vi.spyOn(sharedStore, 'set')
    let preferences: LlmLocalSettings = { tasks: {}, roomProvide: {}, recentModels: [] }
    const local = { get: () => preferences, set: vi.fn((next: LlmLocalSettings) => { preferences = next }) }
    const catalog = createOfferModelCatalog(sharedStore.get()!, async () => [ref.model, 'model-2'])
    await catalog.refresh(ref.providerId)
    const sources = offerModelSources(catalog.store.get()!, local.get().roomProvide)
    const second = { ...ref, model: 'model-2' }
    const rows = [selected, { name: second.model, ref: second }]
    const share = refsToProvide(sources, rows)
    expect(share).toEqual([ref, second])
    expect(roomForOfferModels(sources, rows, '')).toBeUndefined()
    expect(writeShared).not.toHaveBeenCalled()
    expect(local.set).not.toHaveBeenCalled()

    const room = provideOfferModels(share!, 'Offer room', local, sharedStore)
    expect(writeShared).toHaveBeenCalledTimes(1)
    expect(local.set).toHaveBeenCalledTimes(1)
    expect(room.roomId).toMatch(/^[0-9a-f-]{36}$/)
    const saved = sharedStore.get()!
    expect(saved.providers[0]).toEqual(configWithHttp().providers[0])
    const connection = saved.providers.find(provider => provider.id === room.providerId)!
    expect(roomIdFromBaseUrl(connection.baseUrl)).toBe(room.roomId)
    expect(connection.apiKey).toBe('')
    expect(local.get().roomProvide[room.providerId]).toEqual({ enabled: true, shared: [ref, second] })
    expect(roomForOfferModels(offerModelSources(saved, local.get().roomProvide), rows, '')?.id).toBe(room.roomId)
    expect(provideOfferModels(share!, 'Offer room', local, sharedStore)).toEqual(room)
    expect(writeShared).toHaveBeenCalledTimes(1)
  })
})
