import { releaseRoomConsumersForCatalog } from '@tik-choco/mistai'
import { providerKind } from '@tik-choco/mistai/llm-config'
import type { ModelRefV1 } from '@tik-choco/mistai/llm-config'
import { LockKeyhole } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { errorText } from '../i18n'
import type { Messages } from '../i18n'
import { createOfferModelCatalog, isModelConnection, offerModelSources, refsToProvide, roomForOfferModels } from '../lib/offerModels'
import { offerLimits } from '../lib/offers'
import type { Offer, OfferInput } from '../lib/offers'
import type { ProfileDirectory } from '../lib/profiles'
import { roomIdLimit, roomIdValid } from '../lib/wire'
import { Dialog, Heading } from './common'
import { ProfileSetup } from './Profile'
import { provideModels } from './Settings'
import type { useAiNetwork } from './Settings'

const durationMax = 3650
const limitMax = 1_000_000
const modelRow = (name = '', description = '', ref?: ModelRefV1) => ({ id: crypto.randomUUID(), name, description, ref })
const modelOption = (providerId: string, name: string) => JSON.stringify([providerId, name])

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

export function OfferForm({ offer, room, language, did, profiles, ai, t, save }: {
  offer?: Offer; room: string; language: OfferInput['lang']; did: string; profiles: ProfileDirectory; ai: ReturnType<typeof useAiNetwork>
  t: Messages; save(input: OfferInput, roomId: string, displayName: string): Promise<void>
}) {
  const [models, setModels] = useState(() => offer?.models.map(model => modelRow(model.name, model.description)) ?? [modelRow()])
  const [manualRoom, setManualRoom] = useState(room)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmProvide, setConfirmProvide] = useState(false)
  const [provideError, setProvideError] = useState(false)
  const catalog = useMemo(() => createOfferModelCatalog(ai.config), [ai.config])
  const [, updateCatalog] = useState(0)
  useEffect(() => {
    const update = () => updateCatalog(version => version + 1)
    const stopConfig = catalog.store.subscribe?.(update)
    const stopStatus = catalog.subscribeStatus(update)
    for (const provider of ai.config.providers.filter(isModelConnection)) {
      const hosting = providerKind(provider) === 'room' && ai.roomProvide[provider.id]?.enabled
      if (!hosting && !provider.models?.length) void catalog.refresh(provider, { force: true })
    }
    return () => { stopConfig?.(); stopStatus(); releaseRoomConsumersForCatalog(catalog) }
  }, [catalog, ai.config, ai.roomProvide])
  const config = catalog.store.get() ?? ai.config
  const sources = offerModelSources(config, ai.roomProvide)
  const options = sources.filter(source => source.models.length)
  const hasCatalog = options.length > 0
  const connections = config.providers.filter(isModelConnection)
  const fetching = connections.some(provider => catalog.status(provider)?.phase === 'fetching')
  const failed = connections.filter(provider => catalog.status(provider)?.phase === 'error')
  const selectedModels = models.some(model => model.ref)
  const matchedRoom = selectedModels ? roomForOfferModels(sources, models, manualRoom) : undefined
  const roomId = selectedModels ? matchedRoom?.id ?? '' : manualRoom
  const unassigned = selectedModels && !matchedRoom
  const share = unassigned ? refsToProvide(sources, models) : undefined
  const sharedRooms = sources.filter(source => source.room?.shared?.length && source.models.length)
  const displayName = profiles.find(did)?.body.displayName?.trim()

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
    if (unassigned) next.room = share ? t.provideRequired : t.modelsNeedSameRoom
    setErrors(next)
    setFailure('')
    const firstError = Object.keys(next)[0]
    if (firstError) {
      requestAnimationFrame(() => {
        const control = form.elements.namedItem(firstError)
        if (form.isConnected && control instanceof HTMLElement) control.focus()
      })
      return
    }
    setBusy(true)
    try { await save(input, room, displayName) }
    catch (error) { setFailure(errorText(t, error)) }
    finally { setBusy(false) }
  }

  return <>
    <Heading title={offer ? t.editOffer : t.newOffer} />
    {!displayName && <ProfileSetup profiles={profiles} t={t} />}
    <form class="panel form offer-form" data-testid="offer-form" noValidate aria-busy={busy} onSubmit={event => {
      event.preventDefault()
      void submit(event.currentTarget)
    }} onInput={event => {
      const target = event.target
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) clearErrors(target.name)
    }}>
      <fieldset class="form-section">
        <legend>{t.basicInfo}</legend>
        <FormField name="title" label={t.title} error={errors.title}>
          <input {...field('title')} required maxLength={offerLimits.title} defaultValue={offer?.title} />
        </FormField>
        <FormField name="description" label={t.description} error={errors.description}>
          <textarea {...field('description')} required rows={4} maxLength={offerLimits.description} defaultValue={offer?.description} />
        </FormField>
        <div class="split">
          <FormField name="tags" label={t.tags} error={errors.tags}>
            <input {...field('tags')} defaultValue={offer?.tags.join(', ')} />
          </FormField>
          <label>{t.offerLanguage}<select name="lang" defaultValue={offer?.lang ?? language}>
            <option value="ja">日本語</option><option value="en">English</option>
          </select></label>
        </div>
      </fieldset>
      <fieldset class="form-section">
        <legend>{t.models}</legend>
        {sharedRooms.length > 0 && <FormField name="shared-room" label={t.sharedRoom} hint={t.sharedRoomHelp}>
          <select name="shared-room" data-testid="shared-room" value={sharedRooms.some(source => source.room?.id === roomId) ? roomId : ''} aria-describedby="shared-room-help"
            onChange={event => chooseRoom(event.currentTarget.value)}>
            <option value="" disabled>{t.selectRoom}</option>
            {sharedRooms.map(source => <option key={source.id} value={source.room?.id}>{source.label || t.roomId}</option>)}
          </select>
        </FormField>}
        {fetching && <p role="status" class="muted">{t.fetchingModels}</p>}
        {!!failed.length && <div class="form-field">
          <p role="alert" class="field-error">{t.fetchModelsFailed.replace('{connections}', failed.map(provider => provider.label).join(', '))}</p>
          <div><button type="button" onClick={() => failed.forEach(provider => void catalog.refresh(provider, { force: true }))}>
            {t.retryModels}
          </button></div>
        </div>}
        {models.map((model, index) => {
          const nameKey = 'model-name-' + index
          const descriptionKey = 'model-description-' + index
          const known = options.some(source => source.id === model.ref?.providerId && source.models.includes(model.name))
          return <div class="model-form" key={model.id}>
            <FormField name={nameKey} label={t.modelName} hint={hasCatalog ? undefined : t.modelHelp} error={errors[nameKey]}>
              {hasCatalog ? <select {...field(nameKey)} class="offer-model-picker" required data-testid={'model-picker-' + index}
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
        })}
        <div><button type="button" disabled={models.length >= offerLimits.models}
          onClick={() => setModels(rows => [...rows, modelRow()])}>{t.addModel}</button></div>
        {!hasCatalog && <div><a href="#/settings/ai">{t.setupAiSharing}</a></div>}
        {unassigned && <div class="form-field">
          <p class="muted">{share ? t.provideRequired : t.modelsNeedSameRoom}</p>
          {share && <div><button type="button" data-testid="offer-provide-model" onClick={() => {
            setProvideError(false)
            setConfirmProvide(true)
          }}>{share.length === 1 ? t.provideModel : t.provideModels}</button></div>}
        </div>}
      </fieldset>
      <fieldset class="form-section">
        <legend>{t.terms}</legend>
        <div class="split">
          <FormField name="duration" label={t.duration} error={errors.duration}>
            <input {...field('duration')} type="number" required min={1} max={durationMax} defaultValue={offer?.terms.durationDays ?? 7} />
          </FormField>
          <FormField name="limit" label={t.limit} error={errors.limit}>
            <input {...field('limit')} type="number" required min={1} max={limitMax} defaultValue={offer?.terms.dailyLimit ?? 50} />
          </FormField>
        </div>
        <FormField name="notes" label={t.notes} error={errors.notes}>
          <textarea {...field('notes')} rows={2} maxLength={offerLimits.notes} defaultValue={offer?.terms.notes} />
        </FormField>
      </fieldset>
      <fieldset class="form-section">
        <legend><LockKeyhole size={16} aria-hidden="true" />{t.privateConnection}</legend>
        <p class="muted" id="room-help">{t.roomHelp}</p>
        <FormField name="room" label={t.privateRoom} error={errors.room}>
          <input {...field('room', 'room-help')} value={roomId} readOnly={selectedModels} maxLength={roomIdLimit} spellcheck={false}
            autocomplete="off" onInput={event => setManualRoom(event.currentTarget.value)} />
        </FormField>
        {(matchedRoom?.shared || sharedRooms.some(source => source.room?.id === roomId)) && <small>{t.browserProviding}</small>}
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
