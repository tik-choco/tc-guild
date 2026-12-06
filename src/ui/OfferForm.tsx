import { releaseRoomConsumersForCatalog } from '@tik-choco/mistai'
import type { ModelRefV1 } from '@tik-choco/mistai/llm-config'
import { LockKeyhole } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { errorText } from '../i18n'
import type { Messages } from '../i18n'
import {
  connectionsToFetch, createOfferModelCatalog, isModelConnection, offerModelSources, offerModelState, offerRoom, refsToProvide,
  unlistedModels,
} from '../lib/offerModels'
import { offerLimits } from '../lib/offers'
import type { Offer, OfferInput } from '../lib/offers'
import type { ProfileDirectory } from '../lib/profiles'
import { roomIdLimit, roomIdValid } from '../lib/wire'
import { Dialog, Heading } from './common'
import { clearOfferDraft, initialOfferEntry, modelRow, readOfferDraft, writeOfferDraft } from './offerDraft'
import type { ModelRow } from './offerDraft'
import { ProfileSetup } from './Profile'
import { provideModels } from './Settings'
import type { useAiNetwork } from './Settings'

const durationMax = 3650
const limitMax = 1_000_000
const modelOption = (providerId: string, name: string) => JSON.stringify([providerId, name])
const draftFields = ['title', 'description', 'tags', 'lang', 'duration', 'limit', 'notes']
const aiSettings = '#/settings/ai'

function FormField({ name, label, error, hint, children }: {
  name: string; label: string; error?: string; hint?: string; children: ComponentChildren
}) {
  return <div class="form-field">
    <label>{label}{children}</label>
    {hint && <small id={name + '-help'}>{hint}</small>}
    {error && <small id={name + '-error'} class="field-error">{error}</small>}
  </div>
}

function validateOffer(input: OfferInput, room: string, t: Messages) {
  const errors: Record<string, string> = {}
  function checkText(key: string, value: string, max: number, required = false) {
    if (required && !value) errors[key] = t.fieldRequired
    else if (value.length > max) errors[key] = t.fieldTooLong.replace('{max}', String(max))
  }
  function checkNumber(key: string, value: number, max: number) {
    if (!Number.isSafeInteger(value) || value < 1 || value > max) errors[key] = t.wholeNumber.replace('{max}', String(max))
  }
  checkText('title', input.title, offerLimits.title, true)
  checkText('description', input.description, offerLimits.description, true)
  const names = new Set<string>()
  input.models.forEach((model, index) => {
    const key = 'model-name-' + index
    checkText(key, model.name, offerLimits.name, true)
    if (model.name && names.has(model.name)) errors[key] = t.duplicateModel
    names.add(model.name)
    checkText('model-description-' + index, model.description, offerLimits.modelDescription)
  })
  checkNumber('duration', input.terms.durationDays, durationMax)
  checkNumber('limit', input.terms.dailyLimit, limitMax)
  checkText('notes', input.terms.notes, offerLimits.notes)
  if (input.tags.length > offerLimits.tags || input.tags.some(tag => tag.length > offerLimits.tag)) errors.tags = t.tooManyTags
  if (room && !roomIdValid(room)) errors.room = t.invalidRoom
  return errors
}

export function OfferForm({ offer, version, room, language, draftKey, did, profiles, ai, t, save }: {
  offer?: Offer; version?: string; room: string; language: OfferInput['lang']; draftKey: string; did: string
  profiles: ProfileDirectory; ai: ReturnType<typeof useAiNetwork>
  t: Messages; save(input: OfferInput, roomId: string, displayName: string): Promise<void>
}) {
  // Restores what was entered before leaving this form, for example to set up an AI connection.
  const [draft] = useState(() => readOfferDraft(draftKey, version))
  const [entry] = useState(() => initialOfferEntry(offer, room, draft))
  const fields = useRef<Record<string, string>>(draft?.fields ?? {})
  const [models, setModels] = useState(entry.models)
  const [manualRoom, setManualRoom] = useState(entry.room)
  const [manualOpen, setManualOpen] = useState(entry.manual)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmProvide, setConfirmProvide] = useState(false)
  const [provideError, setProvideError] = useState(false)
  const saved = useRef(false)
  const mounted = useRef(false)
  const catalog = useMemo(() => createOfferModelCatalog(ai.config), [ai.config])
  const [, updateCatalog] = useState(0)
  useEffect(() => {
    const update = () => updateCatalog(version => version + 1)
    const stopConfig = catalog.store.subscribe?.(update)
    const stopStatus = catalog.subscribeStatus(update)
    for (const provider of connectionsToFetch(ai.config, ai.roomProvide)) void catalog.refresh(provider, { force: true })
    return () => { stopConfig?.(); stopStatus(); releaseRoomConsumersForCatalog(catalog) }
  }, [catalog, ai.config, ai.roomProvide])
  useEffect(() => {
    if (mounted.current) persist()
    mounted.current = true
  }, [models, manualRoom, manualOpen])
  const config = catalog.store.get() ?? ai.config
  const sources = offerModelSources(config, ai.roomProvide)
  const state = offerModelState(config, ai.roomProvide, sources, provider => catalog.status(provider))
  const picking = state === 'ready' && !manualOpen
  const options = sources.filter(source => source.models.length)
  const connections = config.providers.filter(isModelConnection)
  const fetching = connections.some(provider => catalog.status(provider)?.phase === 'fetching')
  const failed = connections.filter(provider => catalog.status(provider)?.phase === 'error')
  const { roomId, matched: matchedRoom, unassigned } = offerRoom(sources, models, manualRoom, picking)
  const share = unassigned ? refsToProvide(sources, models) : undefined
  const sharedRooms = sources.filter(source => source.room?.shared?.length && source.models.length)
  const hosted = !!matchedRoom?.shared || sharedRooms.some(source => source.room?.id === roomId)
  const displayName = profiles.find(did)?.body.displayName?.trim()

  function persist(form?: HTMLFormElement) {
    if (saved.current) return
    if (form) {
      const data = new FormData(form)
      fields.current = Object.fromEntries(draftFields.map(name => [name, String(data.get(name) ?? '')]))
    }
    writeOfferDraft(draftKey, { fields: fields.current, models, room: manualRoom, manual: manualOpen }, version)
  }

  const initial = (name: string, fallback?: string) => fields.current[name] ?? fallback

  function field(name: string, hint?: string) {
    return {
      name,
      'aria-invalid': errors[name] ? true : undefined,
      'aria-describedby': [hint, errors[name] && name + '-error'].filter(Boolean).join(' ') || undefined,
    }
  }

  function clearErrors(...names: string[]) {
    setErrors(previous => {
      if (!names.some(name => previous[name])) return previous
      const next = { ...previous }
      for (const name of names) delete next[name]
      return next
    })
  }

  function chooseRoom(id: string) {
    const selected = sharedRooms.find(candidate => candidate.room?.id === id)
    if (!selected) return
    setManualRoom(id)
    setModels(rows => selected.models.slice(0, offerLimits.models).map(name => {
      const ref = { providerId: selected.id, model: name }
      const prior = rows.find(row => row.name === name)
      return prior ? { ...prior, ref } : modelRow(name, '', ref)
    }))
    clearErrors('room', ...Object.keys(errors).filter(name => name.startsWith('model-')))
  }

  function changeModel(id: string, name: string, ref?: ModelRefV1) {
    setModels(rows => rows.map(row => row.id === id ? { ...row, name, ref } : row))
    clearErrors('room')
  }

  function toggleManual(open: boolean) {
    if (open === manualOpen) return
    // Switching to manual entry keeps the Room of the models picked so far.
    if (open && !manualRoom && matchedRoom) setManualRoom(matchedRoom.id)
    setManualOpen(open)
  }

  function startProviding() {
    if (!confirmProvide || !share) return
    try {
      const result = provideModels(share, t.offerRoomLabel.replace('{model}', share[0].model))
      setManualRoom(result.roomId)
      setModels(rows => rows.map(row => row.name.trim() ? { ...row, ref: { providerId: result.providerId, model: row.name } } : row))
      clearErrors('room')
      setConfirmProvide(false)
    } catch { setProvideError(true) }
  }

  async function submit(form: HTMLFormElement) {
    if (busy || !displayName) return
    const data = new FormData(form)
    const value = (key: string) => String(data.get(key) ?? '').trim()
    const input: OfferInput = {
      title: value('title'),
      description: value('description'),
      models: models.map(model => ({ name: model.name.trim(), description: model.description.trim() })),
      terms: { durationDays: Number(value('duration')), dailyLimit: Number(value('limit')), notes: value('notes') },
      tags: [...new Set(value('tags').split(/[,、]/).map(tag => tag.trim()).filter(Boolean))],
      lang: value('lang') === 'en' ? 'en' : 'ja',
    }
    const room = roomId.trim()
    const next = validateOffer(input, room, t)
    if (picking) for (const index of unlistedModels(sources, models)) next['model-name-' + index] ??= t.chooseListedModel
    if (unassigned) next.room = share ? t.provideRequired : t.modelsNeedSameRoom
    setErrors(next)
    setFailure('')
    if (Object.keys(next).length) {
      // Manual entries may be folded away; show them so the first problem can be focused.
      if (!picking && Object.keys(next).some(name => name === 'room' || name.startsWith('model-'))) setManualOpen(true)
      requestAnimationFrame(() => {
        const control = form.querySelector('[aria-invalid="true"], [data-invalid]')
        if (form.isConnected && control instanceof HTMLElement) control.focus()
      })
      return
    }
    setBusy(true)
    try {
      await save(input, room, displayName)
      saved.current = true
      clearOfferDraft(draftKey)
    } catch (error) { setFailure(errorText(t, error)) }
    finally { setBusy(false) }
  }

  function modelFields(model: ModelRow, index: number) {
    const nameKey = 'model-name-' + index
    const descriptionKey = 'model-description-' + index
    const known = options.some(source => source.id === model.ref?.providerId && source.models.includes(model.name))
    return <div class="model-form" key={model.id}>
      <FormField name={nameKey} label={t.modelName} hint={picking ? undefined : t.modelHelp} error={errors[nameKey]}>
        {picking ? <select {...field(nameKey)} class="offer-model-picker" required data-testid={'model-picker-' + index}
          value={known && model.ref ? modelOption(model.ref.providerId, model.name) : model.name ? 'current' : ''}
          onChange={event => {
            const { providerId, model: name } = event.currentTarget.selectedOptions[0]?.dataset ?? {}
            if (!providerId || !name) return
            changeModel(model.id, name, { providerId, model: name })
            clearErrors(nameKey)
          }}>
          <option value="" disabled>{t.selectModel}</option>
          {model.name && !known && <option value="current" disabled>{model.name}</option>}
          {options.map(source => <optgroup key={source.id} label={[source.label, source.room ? t.roomConnection : 'HTTP'].filter(Boolean).join(' · ')}>
            {source.models.map(name => <option key={name} value={modelOption(source.id, name)}
              data-provider-id={source.id} data-model={name}>{name}</option>)}
          </optgroup>)}
        </select> : <input {...field(nameKey, nameKey + '-help')} required maxLength={offerLimits.name} value={model.name}
          spellcheck={false} onInput={event => changeModel(model.id, event.currentTarget.value)} />}
      </FormField>
      <FormField name={descriptionKey} label={t.modelDescription} error={errors[descriptionKey]}>
        <input {...field(descriptionKey)} maxLength={offerLimits.modelDescription} value={model.description}
          onInput={event => {
            const description = event.currentTarget.value
            setModels(rows => rows.map(row => row.id === model.id ? { ...row, description } : row))
          }} />
      </FormField>
      {models.length > 1 && <button type="button" onClick={() => {
        setModels(rows => rows.filter(row => row.id !== model.id))
        clearErrors('room', ...Object.keys(errors).filter(name => name.startsWith('model-')))
      }}>{t.removeModel}</button>}
    </div>
  }

  const addModel = <div><button type="button" disabled={models.length >= offerLimits.models}
    onClick={() => setModels(rows => [...rows, modelRow()])}>{t.addModel}</button></div>

  return <>
    <Heading title={offer ? t.editOffer : t.newOffer} />
    {!displayName && <ProfileSetup profiles={profiles} t={t} />}
    <form class="panel form offer-form" data-testid="offer-form" noValidate aria-busy={busy} onSubmit={event => {
      event.preventDefault()
      void submit(event.currentTarget)
    }} onInput={event => {
      const target = event.target
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) clearErrors(target.name)
      persist(event.currentTarget)
    }} onChange={event => persist(event.currentTarget)}>
      <fieldset class="form-section">
        <legend>{t.basicInfo}</legend>
        <FormField name="title" label={t.title} error={errors.title}>
          <input {...field('title')} required maxLength={offerLimits.title} defaultValue={initial('title', offer?.title)} />
        </FormField>
        <FormField name="description" label={t.description} error={errors.description}>
          <textarea {...field('description')} required rows={4} maxLength={offerLimits.description}
            defaultValue={initial('description', offer?.description)} />
        </FormField>
        <div class="split">
          <FormField name="tags" label={t.tags} error={errors.tags}>
            <input {...field('tags')} defaultValue={initial('tags', offer?.tags.join(', '))} />
          </FormField>
          <label>{t.offerLanguage}<select name="lang" defaultValue={initial('lang', offer?.lang ?? language)}>
            <option value="ja">日本語</option><option value="en">English</option>
          </select></label>
        </div>
      </fieldset>
      <fieldset class="form-section" data-testid="offer-models" data-state={state}>
        <legend>{t.models}</legend>
        {state === 'none' && <div class="ai-setup">
          <p>{t.aiSetupHint}</p>
          <small>{t.aiSetupOrigin}</small>
          <div><a class="button primary" href={aiSettings} data-testid="offer-ai-settings">{t.openAiSettings}</a></div>
        </div>}
        {(state === 'loading' || fetching) && <p role="status" class="muted">{t.fetchingModels}</p>}
        {!!failed.length && <div class="form-field">
          <p role="alert" class="field-error">{t.fetchModelsFailed.replace('{connections}', failed.map(provider => provider.label).join(', '))}</p>
          <div><button type="button" onClick={() => failed.forEach(provider => void catalog.refresh(provider, { force: true }))}>
            {t.retryModels}
          </button></div>
        </div>}
        {(state === 'empty' || state === 'failed') && <div class="ai-setup">
          {state === 'empty' && <p>{t.noConnectionModels}</p>}
          <div><a class="button" href={aiSettings} data-testid="offer-ai-settings">{t.checkAiSettings}</a></div>
        </div>}
        {picking && <>
          {sharedRooms.length > 0 && <FormField name="shared-room" label={t.sharedRoom} hint={t.sharedRoomHelp}>
            <select name="shared-room" data-testid="shared-room" value={sharedRooms.some(source => source.room?.id === roomId) ? roomId : ''}
              aria-describedby="shared-room-help" onChange={event => chooseRoom(event.currentTarget.value)}>
              <option value="" disabled>{t.selectRoom}</option>
              {sharedRooms.map(source => <option key={source.id} value={source.room?.id}>{source.label || t.roomId}</option>)}
            </select>
          </FormField>}
          {models.map(modelFields)}
          {addModel}
          {unassigned ? <div class="form-field">
            <p id="room-error" tabIndex={-1} data-invalid={errors.room ? '' : undefined} role={errors.room ? 'alert' : undefined}
              class={errors.room ? 'field-error' : 'muted'}>{share ? t.provideRequired : t.modelsNeedSameRoom}</p>
            {share && <div><button type="button" data-testid="offer-provide-model" onClick={() => {
              setProvideError(false)
              setConfirmProvide(true)
            }}>{share.length === 1 ? t.provideModel : t.provideModels}</button></div>}
          </div> : <p class="muted room-auto" data-testid="offer-room-auto"><LockKeyhole size={16} aria-hidden="true" />{t.roomAuto}</p>}
          {hosted && <small>{t.browserProviding}</small>}
        </>}
        <details class="manual-entry" open={manualOpen} onToggle={event => toggleManual(event.currentTarget.open)}>
          <summary data-testid="offer-manual-entry">{t.manualEntry}</summary>
          {!picking && <div class="manual-body">
            <p class="muted">{t.manualEntryHelp}</p>
            {models.map(modelFields)}
            {addModel}
            <FormField name="room" label={t.privateRoom} hint={t.roomHelp} error={errors.room}>
              <input {...field('room', 'room-help')} value={manualRoom} maxLength={roomIdLimit} spellcheck={false}
                autocomplete="off" onInput={event => setManualRoom(event.currentTarget.value)} />
            </FormField>
            {hosted && <small>{t.browserProviding}</small>}
          </div>}
        </details>
      </fieldset>
      <fieldset class="form-section">
        <legend>{t.terms}</legend>
        <div class="split">
          <FormField name="duration" label={t.duration} error={errors.duration}>
            <input {...field('duration')} type="number" required min={1} max={durationMax}
              defaultValue={initial('duration', String(offer?.terms.durationDays ?? 7))} />
          </FormField>
          <FormField name="limit" label={t.limit} error={errors.limit}>
            <input {...field('limit')} type="number" required min={1} max={limitMax}
              defaultValue={initial('limit', String(offer?.terms.dailyLimit ?? 50))} />
          </FormField>
        </div>
        <FormField name="notes" label={t.notes} error={errors.notes}>
          <textarea {...field('notes')} rows={2} maxLength={offerLimits.notes} defaultValue={initial('notes', offer?.terms.notes)} />
        </FormField>
      </fieldset>
      {failure && <p class="error" role="alert">{failure}</p>}
      <div class="actions"><button class="primary" type="submit" data-testid="offer-save" disabled={busy || !displayName}>{t.save}</button></div>
    </form>
    <Dialog open={confirmProvide} title={t.confirmProvide} closeLabel={t.close} onClose={() => setConfirmProvide(false)}>
      <div class="ob-body">
        <h2>{t.confirmProvide}</h2>
        <p>{t.confirmProvideHelp}</p>
        <ul class="models">{share?.map(ref => <li key={ref.model}>{ref.model}</li>)}</ul>
        <p>{t.browserProviding}</p>
        {provideError && <p role="alert" class="field-error">{t.provideFailed}</p>}
      </div>
      <footer class="ob-footer confirmation-actions">
        <button type="button" onClick={() => setConfirmProvide(false)}>{t.cancel}</button>
        <button type="button" class="primary" data-testid="offer-confirm-provide-model" disabled={!share} onClick={startProviding}>
          {t.confirmProvideAction}
        </button>
      </footer>
    </Dialog>
  </>
}
