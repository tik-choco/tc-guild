import { afterEach, describe, expect, it, vi } from 'vitest'
import { formOrigin } from './navigation'
import { clearOfferDraft, initialOfferEntry, offerDraftKey, readOfferDraft, writeOfferDraft } from './offerDraft'
import type { OfferDraft } from './offerDraft'

const draft = (title: string, room = 'private-room'): OfferDraft => ({
  fields: { title, description: 'Description', tags: 'chat', lang: 'en', duration: '7', limit: '50', notes: '' },
  models: [{ id: 'row', name: 'model-1', description: '', ref: { providerId: 'http', model: 'model-1' } }],
  room, manual: true,
})

describe('offer drafts', () => {
  afterEach(() => {
    for (const key of [offerDraftKey(), offerDraftKey('did/a'), offerDraftKey('did/b')]) clearOfferDraft(key)
    vi.unstubAllGlobals()
  })

  it('keeps a new offer and each edited offer apart', () => {
    writeOfferDraft(offerDraftKey(), draft('New'))
    writeOfferDraft(offerDraftKey('did/a'), draft('Edit A', 'room-a'), 'rev-1')
    expect(readOfferDraft(offerDraftKey())?.fields.title).toBe('New')
    expect(readOfferDraft(offerDraftKey('did/a'), 'rev-1')).toEqual(draft('Edit A', 'room-a'))
    expect(readOfferDraft(offerDraftKey('did/b'), 'rev-1')).toBeUndefined()
  })

  it('returns a copy that later edits do not change', () => {
    const value = draft('New')
    writeOfferDraft(offerDraftKey(), value)
    value.fields.title = 'Changed'
    readOfferDraft(offerDraftKey())!.models[0].name = 'changed'
    expect(readOfferDraft(offerDraftKey())).toEqual(draft('New'))
  })

  it('is discarded once saved and when the edited offer has changed', () => {
    writeOfferDraft(offerDraftKey(), draft('New'))
    clearOfferDraft(offerDraftKey())
    expect(readOfferDraft(offerDraftKey())).toBeUndefined()

    writeOfferDraft(offerDraftKey('did/a'), draft('Edit A'), 'rev-1')
    expect(readOfferDraft(offerDraftKey('did/a'), 'rev-2')).toBeUndefined()
    expect(readOfferDraft(offerDraftKey('did/a'), 'rev-1')).toBeUndefined()
  })

  it('keeps the private Room ID out of web storage', () => {
    const storage = () => ({ getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn() })
    const local = storage(), session = storage()
    vi.stubGlobal('localStorage', local)
    vi.stubGlobal('sessionStorage', session)
    writeOfferDraft(offerDraftKey(), draft('New', 'secret-room'))
    expect(readOfferDraft(offerDraftKey())?.room).toBe('secret-room')
    clearOfferDraft(offerDraftKey())
    for (const area of [local, session]) for (const method of Object.values(area)) expect(method).not.toHaveBeenCalled()
  })
})

describe('starting the offer form', () => {
  it('shows a saved offer’s model names and Room ID for editing as they are', () => {
    const saved = { models: [{ name: 'served-by-mistl', description: 'Chat' }] }
    const entry = initialOfferEntry(saved, 'saved-room')
    expect(entry.manual).toBe(true)
    expect(entry.room).toBe('saved-room')
    expect(entry.models.map(({ name, description, ref }) => ({ name, description, ref })))
      .toEqual([{ name: 'served-by-mistl', description: 'Chat', ref: undefined }])
  })

  it('starts a new offer from the AI connection list', () => {
    const entry = initialOfferEntry(undefined, '')
    expect(entry).toMatchObject({ manual: false, room: '', models: [{ name: '', description: '' }] })
  })

  it('prefers an unfinished draft', () => {
    expect(initialOfferEntry({ models: [] }, 'saved-room', { ...draft('Edit'), manual: false }))
      .toEqual({ models: draft('Edit').models, room: 'private-room', manual: false })
  })
})

describe('returning to the offer form', () => {
  it('offers the way back only when settings was opened from the form', () => {
    const fromForm = formOrigin(undefined, { page: 'new' }, '#/new')
    expect(fromForm).toBe('#/new')
    const aiTab = formOrigin(fromForm, { page: 'settings', tab: 'ai' }, '#/settings/ai')
    expect(aiTab).toBe('#/new')
    expect(formOrigin(aiTab, { page: 'settings', tab: 'general' }, '#/settings')).toBe('#/new')
    expect(formOrigin(aiTab, { page: 'browse' }, '#/')).toBeUndefined()
    expect(formOrigin(undefined, { page: 'settings', tab: 'ai' }, '#/settings/ai')).toBeUndefined()
    expect(formOrigin(undefined, { page: 'edit', key: 'did/a' }, '#/edit/did/a')).toBe('#/edit/did/a')
  })
})
