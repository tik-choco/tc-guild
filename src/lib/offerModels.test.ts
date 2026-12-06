import { createMemoryLlmConfigStore, createRoomProvider, emptyLlmConfig, patchProvider, roomIdFromBaseUrl } from '@tik-choco/mistai/llm-config'
import type { LlmLocalSettings } from '@tik-choco/mistai/preact'
import { describe, expect, it, vi } from 'vitest'
import type { ModelFetchStatus } from '@tik-choco/mistai'
import type { SharedLlmConfigV1 } from '@tik-choco/mistai/llm-config'
import {
  connectionsToFetch, createOfferModelCatalog, offerModelSources, offerModelState, offerRoom, provideOfferModels, refsToProvide,
  roomForOfferModels, unlistedModels,
} from './offerModels'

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

describe('offer model state', () => {
  type RoomProvide = LlmLocalSettings['roomProvide']
  function stateOf(config: SharedLlmConfigV1, status: (id: string) => ModelFetchStatus | undefined = () => undefined, roomProvide: RoomProvide = {}) {
    return offerModelState(config, roomProvide, offerModelSources(config, roomProvide), provider => status(provider.id))
  }
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
  }

  it('has no list without a usable connection', () => {
    expect(stateOf(emptyLlmConfig())).toBe('none')
    const disabled = { ...emptyLlmConfig(), providers: [{ ...configWithHttp([ref.model]).providers[0], enabled: false }] }
    expect(stateOf(disabled)).toBe('none')
    const invalid = { ...emptyLlmConfig(), providers: [{ id: 'bad', label: 'Bad', baseUrl: 'not a url', apiKey: '' }] }
    expect(stateOf(invalid)).toBe('none')
  })

  it('stays loading until a pending fetch settles, then lists the models', async () => {
    const response = deferred<string[]>()
    const catalog = createOfferModelCatalog(configWithHttp(), () => response.promise)
    const state = () => stateOf(catalog.store.get()!, id => catalog.status(id))
    // Before the form starts fetching, the connection already counts as loading rather than showing manual entry.
    expect(connectionsToFetch(catalog.store.get()!, {}).map(provider => provider.id)).toEqual([ref.providerId])
    expect(state()).toBe('loading')
    const refresh = catalog.refresh(ref.providerId, { force: true })
    expect(state()).toBe('loading')
    response.resolve([ref.model])
    await refresh
    expect(state()).toBe('ready')
    expect(connectionsToFetch(catalog.store.get()!, {})).toEqual([])
  })

  it('reports a failed fetch and recovers through a retry', async () => {
    let attempt = 0
    const catalog = createOfferModelCatalog(configWithHttp(), async () => {
      if (attempt++ === 0) throw new Error('offline')
      return [ref.model]
    })
    const state = () => stateOf(catalog.store.get()!, id => catalog.status(id))
    await catalog.refresh(ref.providerId, { force: true })
    expect(state()).toBe('failed')
    await catalog.refresh(ref.providerId, { force: true })
    expect(state()).toBe('ready')
  })

  it('tells an empty connection apart from a failed or missing one', async () => {
    const catalog = createOfferModelCatalog(configWithHttp(), async () => [])
    await catalog.refresh(ref.providerId, { force: true })
    expect(stateOf(catalog.store.get()!, id => catalog.status(id))).toBe('empty')

    // A Room this tab serves with nothing shared yet has no list to fetch.
    const hosting = emptyLlmConfig()
    const room = createRoomProvider(hosting, { roomId: 'own-room' }).id
    const roomProvide = { [room]: { enabled: true, shared: [] } }
    expect(connectionsToFetch(hosting, roomProvide)).toEqual([])
    expect(stateOf(hosting, () => undefined, roomProvide)).toBe('empty')
  })

  it('offers the list when any connection has models, even if another failed', () => {
    const config = configWithHttp([ref.model])
    config.providers.push({ id: 'broken', label: 'Broken', baseUrl: 'https://broken.example.test/v1', apiKey: '', models: undefined })
    expect(stateOf(config, id => id === 'broken' ? { phase: 'error', error: 'offline' } : undefined)).toBe('ready')
  })
})

describe('offer Room ID', () => {
  const config = configWithHttp([ref.model])
  const own = createRoomProvider(config, { roomId: 'own-room' }).id
  const roomProvide = { [own]: { enabled: true, shared: [ref] } }
  const sources = offerModelSources(config, roomProvide)

  it('keeps saved model names and the saved Room ID when editing by hand', () => {
    const saved = [{ name: 'served-by-mistl' }, { name: ref.model }]
    expect(offerRoom(sources, saved, 'saved-room', false)).toEqual({ roomId: 'saved-room', unassigned: false })
    // Switching to the list asks for each model to be chosen there.
    expect(unlistedModels(sources, saved)).toEqual([0, 1])
  })

  it('fills in the Room ID from the chosen model without typing it', () => {
    const fromRoom = [{ name: ref.model, ref: { providerId: own, model: ref.model } }]
    expect(offerRoom(sources, fromRoom, '', true)).toMatchObject({ roomId: 'own-room', unassigned: false })
    expect(unlistedModels(sources, fromRoom)).toEqual([])
    // A typed Room ID does not override the chosen model's Room.
    expect(offerRoom(sources, fromRoom, 'typed-room', true).roomId).toBe('own-room')
  })

  it('asks to start hosting when the chosen model is not served in a Room yet', () => {
    const fromHttp = [{ name: 'other-model', ref: { providerId: ref.providerId, model: 'other-model' } }]
    const httpOnly = offerModelSources(configWithHttp(['other-model']), {})
    expect(offerRoom(httpOnly, fromHttp, '', true)).toEqual({ roomId: '', matched: undefined, unassigned: true })
    expect(offerRoom(httpOnly, [{ name: '' }], '', true).unassigned).toBe(false)
    // Rows typed by hand are flagged one by one instead, so they can be chosen from the list.
    expect(offerRoom(httpOnly, [{ name: 'typed' }], 'typed-room', true)).toMatchObject({ roomId: '', unassigned: false })
    expect(unlistedModels(httpOnly, [{ name: 'typed' }])).toEqual([0])
  })
})
