import { useState } from 'preact/hooks'
import { ArrowLeft, ArrowRight, BookOpen, Box, Plus, Search, Store } from 'lucide-preact'
import type { Messages } from '../i18n'
import type { ListedOffer, Offer, OfferInput } from '../lib/offers'
import { matchesOffer, offerLimits } from '../lib/offers'
import { roomIdLimit } from '../lib/wire'
import type { ProfileDirectory } from '../lib/profiles'
import { EmptyState, Heading } from './common'
import { ProfileAvatar } from './Profile'

type Profiles = Pick<ProfileDirectory, 'find' | 'rootFor'>

function providerName(offer: Offer, profiles: Profiles, t: Messages) {
  return profiles.find(offer.providerDid)?.body.displayName || offer.providerName || t.noName
}

export function Catalog({ offers, own, profiles, t }: { offers: ListedOffer[]; own: boolean; profiles: Profiles; t: Messages }) {
  const [search, setSearch] = useState('')
  const [tag, setTag] = useState('')
  const tags = [...new Set(offers.flatMap(record => record.body.tags))].sort((a, b) => a.localeCompare(b))
  const visibleTag = tags.includes(tag) ? tag : ''
  const query = search.trim().toLowerCase()
  const filtered = offers.filter(({ body }) => matchesOffer(body, query, visibleTag, providerName(body, profiles, t)))
  return <>
    <Heading title={own ? t.mine : t.homeTitle}>
      {!own && <p>{t.homeIntro}</p>}
      <a class="button primary" href="#/new"><Plus size={17} aria-hidden="true" />{t.newOffer}</a>
    </Heading>
    {!own && <div class="catalog-filters">
      <div class="search">
        <Search size={18} aria-hidden="true" />
        <input type="search" aria-label={t.search} placeholder={t.search} value={search}
          onInput={event => setSearch(event.currentTarget.value)} />
      </div>
      {tags.length > 0 && <div class="filters">
        {[t.all, ...tags].map((label, i) => <button type="button" key={i ? label : ''} aria-pressed={visibleTag === (i ? label : '')}
          onClick={() => setTag(i ? label : '')}>{label}</button>)}
      </div>}
    </div>}
    {filtered.length ? <ul class="offer-list">
      {filtered.map(({ body: offer, recordId }) => <li key={recordId}>
        <a class="offer-row" href={'#/offer/' + recordId}>
          <span class="row-title">{offer.title}<small>{offer.models.map(model => model.name).join(' · ')}</small>
            <small>{providerName(offer, profiles, t)}</small></span>
          <span class="row-terms">{offer.terms.durationDays}{t.days} · {offer.terms.dailyLimit}{t.perDay}</span>
          <span class="row-arrow"><ArrowRight size={18} aria-hidden="true" /></span>
        </a>
      </li>)}
    </ul> : <EmptyState icon={offers.length ? Search : own ? Store : Box} title={offers.length ? t.noResults : own ? t.noMine : t.noOffers}>
      {!offers.length && !own && <a class="button" href="#/sample"><BookOpen size={16} aria-hidden="true" />{t.sample}</a>}
    </EmptyState>}
  </>
}

export function OfferTerms({ offer, t }: { offer: Pick<Offer, 'models' | 'terms'>; t: Messages }) {
  return <div class="terms">
    <div>
      <h3>{t.models}</h3>
      <ul class="models">{offer.models.map(model => <li key={model.name}>
        <strong>{model.name}</strong>{model.description && <span>{model.description}</span>}
      </li>)}</ul>
    </div>
    <div>
      <h3>{t.terms}</h3>
      <p>{offer.terms.durationDays}{t.days} · {offer.terms.dailyLimit}{t.perDay}</p>
      {offer.terms.notes && <p class="preline">{offer.terms.notes}</p>}
    </div>
  </div>
}

export function SampleOffer({ t }: { t: Messages }) {
  return <>
    <a class="back" href="#/"><ArrowLeft size={16} aria-hidden="true" />{t.back}</a>
    <Heading title={t.sampleHeading}><p>{t.sampleIntro}</p></Heading>
    <article class="panel detail">
      <ul class="tags"><li>{t.sampleTag}</li></ul>
      <h2>{t.sampleTitle}</h2>
      <p>{t.sampleDescription}</p>
      <OfferTerms t={t} offer={{
        models: [{ name: 'Writing Assistant', description: t.sampleModel }],
        terms: { durationDays: 7, dailyLimit: 25, notes: t.sampleNotes },
      }} />
    </article>
  </>
}

export function OfferDetail({ record, owner, pending, busy, profiles, t, request, remove }: {
  record: ListedOffer; owner: boolean; pending: boolean; busy: boolean; profiles: Profiles; t: Messages; request(): void; remove(): void
}) {
  const offer = record.body
  const profile = profiles.find(offer.providerDid)
  const root = profiles.rootFor(offer.providerDid)
  return <>
    <a class="back" href="#/"><ArrowLeft size={16} aria-hidden="true" />{t.back}</a>
    <Heading title={offer.title}><p class="preline">{offer.description}</p></Heading>
    {offer.tags.length > 0 && <ul class="tags">{offer.tags.map(tag => <li key={tag}>{tag}</li>)}</ul>}
    <div class="panel detail">
      <div class="provider-profile">
        <ProfileAvatar profile={profile?.body} name={offer.providerName} />
        <div>
          <p class="party"><strong>{t.provider}</strong> {providerName(offer, profiles, t)} <code>{offer.providerDid}</code></p>
          {root && <p class="muted">{t.verifiedPerson} <code>{root}</code></p>}
        </div>
      </div>
      <OfferTerms offer={offer} t={t} />
      <div class="actions">
        {owner ? <>
          <a class="button primary" href={'#/edit/' + record.recordId}>{t.edit}</a>
          <button type="button" disabled={busy} onClick={() => { if (window.confirm(t.confirmRemove)) remove() }}>{t.remove}</button>
        </> : <>
          <button type="button" class="primary" disabled={busy || pending} onClick={request}>{pending ? t.pending : t.request}</button>
          {!pending && <span class="muted">{t.requestHelp}</span>}
        </>}
      </div>
    </div>
  </>
}

export function OfferForm({ offer, room, language, busy, t, save }: {
  offer?: Offer; room: string; language: OfferInput['lang']; busy: boolean; t: Messages; save(input: OfferInput, roomId: string): void
}) {
  const [models, setModels] = useState(() => (offer?.models ?? [{ name: '', description: '' }])
    .map(model => ({ ...model, id: crypto.randomUUID() })))
  return <>
    <Heading title={offer ? t.editOffer : t.newOffer} />
    <form class="panel form" onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      const value = (key: string) => String(data.get(key) ?? '').trim()
      save({
        title: value('title'),
        description: value('description'),
        models: models.map(model => ({ name: model.name.trim(), description: model.description.trim() })),
        terms: { durationDays: Number(value('duration')), dailyLimit: Number(value('limit')), notes: value('notes') },
        tags: [...new Set(value('tags').split(/[,、]/).map(tag => tag.trim()).filter(Boolean))],
        lang: value('lang') === 'en' ? 'en' : 'ja',
      }, value('room'))
    }}>
      <label>{t.title}<input name="title" required maxLength={offerLimits.title} defaultValue={offer?.title} /></label>
      <label>{t.description}<textarea name="description" required rows={4} maxLength={offerLimits.description} defaultValue={offer?.description} /></label>
      <fieldset>
        <legend>{t.models}</legend>
        {models.map((model, index) => <div class="model-form" key={model.id}>
          <label>{t.modelName}<input required maxLength={offerLimits.name} value={model.name} onInput={event => {
            const name = event.currentTarget.value
            setModels(rows => rows.map((row, i) => i === index ? { ...row, name } : row))
          }} /></label>
          <label>{t.modelDescription}<input maxLength={offerLimits.modelDescription} value={model.description} onInput={event => {
            const description = event.currentTarget.value
            setModels(rows => rows.map((row, i) => i === index ? { ...row, description } : row))
          }} /></label>
          {models.length > 1 && <button type="button" onClick={() => setModels(rows => rows.filter(row => row.id !== model.id))}>{t.removeModel}</button>}
        </div>)}
        <button type="button" disabled={models.length >= offerLimits.models}
          onClick={() => setModels(rows => [...rows, { id: crypto.randomUUID(), name: '', description: '' }])}>{t.addModel}</button>
      </fieldset>
      <fieldset>
        <legend>{t.terms}</legend>
        <div class="split">
          <label>{t.duration}<input name="duration" type="number" required min={1} max={3650} defaultValue={offer?.terms.durationDays ?? 7} /></label>
          <label>{t.limit}<input name="limit" type="number" required min={1} max={1000000} defaultValue={offer?.terms.dailyLimit ?? 50} /></label>
        </div>
        <label>{t.notes}<textarea name="notes" rows={2} maxLength={offerLimits.notes} defaultValue={offer?.terms.notes} /></label>
      </fieldset>
      <div class="split">
        <label>{t.tags}<input name="tags" maxLength={330} defaultValue={offer?.tags.join(', ')} /></label>
        <label>{t.offerLanguage}<select name="lang" defaultValue={offer?.lang ?? language}>
          <option value="ja">日本語</option><option value="en">English</option>
        </select></label>
      </div>
      <label>{t.privateRoom}<input name="room" defaultValue={room} maxLength={roomIdLimit} spellcheck={false} autocomplete="off"
        aria-describedby="room-help" /><small id="room-help">{t.roomHelp}</small></label>
      <div class="actions"><button class="primary" type="submit" disabled={busy}>{t.save}</button></div>
    </form>
  </>
}
