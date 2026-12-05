import { createModelCatalog, resolveSharedTargets } from '@tik-choco/mistai'
import type { ModelListFetcher } from '@tik-choco/mistai'
import {
  createMemoryLlmConfigStore, createRoomProvider, localStorageLlmConfigStore, migrateSharedLlmConfig,
  providerKind, roomIdFromBaseUrl,
} from '@tik-choco/mistai/llm-config'
import type { LlmConfigStore, LlmProviderV1, ModelRefV1, SharedLlmConfigV1 } from '@tik-choco/mistai/llm-config'
import type { LlmLocalSettings } from '@tik-choco/mistai/preact'
import { offerLimits } from './offers'
import { roomIdValid } from './wire'

type RoomProvide = LlmLocalSettings['roomProvide']
type ModelSelection = { name: string; ref?: ModelRefV1 }
type ModelSource = {
  id: string; label: string; models: string[]
  room?: { id: string; providerId: string; shared?: ModelRefV1[] }
}

export function isModelConnection(provider: Pick<LlmProviderV1, 'enabled' | 'baseUrl'>) {
  return provider.enabled !== false && (providerKind(provider) === 'room'
    ? roomIdValid(roomIdFromBaseUrl(provider.baseUrl)) : /^https?:\/\//i.test(provider.baseUrl.trim()))
}

const validName = (name: string) => !!name && name.trim() === name && name.length <= offerLimits.name

export function createOfferModelCatalog(config: SharedLlmConfigV1, fetchModels?: ModelListFetcher) {
  // The normal mistai catalog writes its cache to the shared settings store.
  return createModelCatalog({ store: createMemoryLlmConfigStore(structuredClone(config)), fetchModels })
}

export function offerModelSources(config: SharedLlmConfigV1, roomProvide: RoomProvide): ModelSource[] {
  return config.providers.filter(isModelConnection).map(provider => {
    const id = roomIdFromBaseUrl(provider.baseUrl)
    const sharing = roomProvide[provider.id]
    const shared = id && sharing?.enabled
      ? resolveSharedTargets(config, sharing.shared).filter(isModelConnection).map(({ providerId, model }) => ({ providerId, model }))
      : undefined
    const models = (shared ? shared.map(ref => ref.model) : provider.models ?? []).filter(validName)
    const room = id ? { id, providerId: provider.id, shared } : undefined
    return { id: provider.id, label: provider.label, models: [...new Set(models)], room }
  })
}

export function roomForOfferModels(sources: ModelSource[], models: ModelSelection[], preferred: string) {
  const selected = models.filter(model => model.name.trim())
  if (!selected.length) return
  const rooms = sources.filter(source => source.room && selected.every(({ name, ref }) => {
    if (!source.models.includes(name)) return false
    if (!ref) return true
    return source.id === ref.providerId || source.room?.shared?.find(target => target.model === name)?.providerId === ref.providerId
  }))
  return (rooms.find(source => source.room?.id === preferred) ?? rooms[0])?.room
}

export function refsToProvide(sources: ModelSource[], models: ModelSelection[]): ModelRefV1[] | undefined {
  const selected = models.filter(model => model.name.trim())
  const refs = selected.map(({ ref, name }) => {
    const source = sources.find(source => source.id === ref?.providerId)
    if (!ref || !source || !source.models.includes(name)) return undefined
    return source.room ? source.room.shared?.find(target => target.model === name) : ref
  })
  if (refs.length && new Set(selected.map(model => model.name)).size === refs.length && refs.every(ref => ref !== undefined)) return refs
}

export function provideOfferModels(refs: ModelRefV1[], label: string, local: {
  get(): LlmLocalSettings; set(value: LlmLocalSettings): void
}, store: LlmConfigStore = localStorageLlmConfigStore) {
  // Read the latest shared config when confirming, so catalog refreshes and other edits are preserved.
  const config = structuredClone(store.get())
  if (!config || !refs.length || !refs.every(ref => validName(ref.model))
    || new Set(refs.map(ref => ref.model)).size !== refs.length) throw new Error('provideFailed')
  migrateSharedLlmConfig(config)
  const current = resolveSharedTargets(config, refs).filter(isModelConnection)
  if (current.length !== refs.length) throw new Error('provideFailed')

  // A retry uses the existing room if these same targets are already being served together.
  const preferences = local.get()
  const existing = roomForOfferModels(offerModelSources(config, preferences.roomProvide), refs.map(ref => ({ name: ref.model, ref })), '')
  if (existing) return { providerId: existing.providerId, roomId: existing.id }

  const roomId = crypto.randomUUID()
  const { id, existed } = createRoomProvider(config, { roomId, label })
  if (existed) throw new Error('provideFailed')
  // This store is synchronous in the browser. Verify because mistai handles localStorage failures internally.
  store.set(config)
  if (!store.get()?.providers.some(provider => provider.id === id && roomIdFromBaseUrl(provider.baseUrl) === roomId)) {
    throw new Error('provideFailed')
  }
  local.set({ ...preferences, roomProvide: { ...preferences.roomProvide, [id]: { enabled: true, shared: refs } } })
  return { providerId: id, roomId }
}
