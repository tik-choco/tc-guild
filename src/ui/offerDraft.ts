import type { ModelRefV1 } from '@tik-choco/mistai/llm-config'

export type ModelRow = { id: string; name: string; description: string; ref?: ModelRefV1 }
export type OfferDraft = {
  /** Values of the form's plain fields, by input name. */
  fields: Record<string, string>
  models: ModelRow[]
  room: string
  manual: boolean
}

// Drafts include the private Room ID, so they live only in this tab's memory: never in web storage, the shared bus,
// public records or the URL. A reload starts over.
const drafts = new Map<string, { base: string; draft: OfferDraft }>()

/** A new offer and each edited offer keep separate drafts. */
export const offerDraftKey = (recordKey?: string) => recordKey ? 'edit:' + recordKey : 'new'

/** `base` identifies the offer version being edited; a draft of an older version is dropped. */
export function readOfferDraft(key: string, base = ''): OfferDraft | undefined {
  const entry = drafts.get(key)
  if (entry && entry.base !== base) drafts.delete(key)
  return entry?.base === base ? structuredClone(entry.draft) : undefined
}

export function writeOfferDraft(key: string, draft: OfferDraft, base = '') {
  drafts.set(key, { base, draft: structuredClone(draft) })
}

export function clearOfferDraft(key: string) {
  drafts.delete(key)
}

export const modelRow = (name = '', description = '', ref?: ModelRefV1): ModelRow => ({ id: crypto.randomUUID(), name, description, ref })

/**
 * Where the form starts: an unfinished draft, or the saved offer shown as entered by hand so its model names and
 * Room ID can be saved unchanged, or an empty new offer that picks from the AI connection when it can.
 */
export function initialOfferEntry(saved: { models: { name: string; description: string }[] } | undefined, room: string, draft?: OfferDraft) {
  if (draft) return { models: draft.models, room: draft.room, manual: draft.manual }
  return { models: saved?.models.map(model => modelRow(model.name, model.description)) ?? [modelRow()], room, manual: !!saved }
}
