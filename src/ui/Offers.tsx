import { useState } from 'preact/hooks'
import { ArrowLeft, ArrowRight, BookOpen, Box, Plus, Radio, RefreshCw, Search, Store, WifiOff } from 'lucide-preact'
import type { Messages } from '../i18n'
import type { NetworkStatus } from '../lib/network'
import type { ListedOffer, Offer } from '../lib/offers'
import { matchesOffer } from '../lib/offers'
import type { ProfileDirectory } from '../lib/profiles'
import type { Rental } from '../lib/rentals'
import { AgreementConfirmation, OfferTerms } from './AgreementConfirmation'
import { EmptyState, Heading } from './common'
import { PartyProfile } from './Profile'

type Profiles = Pick<ProfileDirectory, 'find' | 'rootFor'>

function providerName(offer: Offer, profiles: Profiles, t: Messages) {
  return profiles.find(offer.providerDid)?.body.displayName || offer.providerName || t.noName
}

export function Catalog({ offers, own, network, profiles, t }: {
  offers: ListedOffer[]; own: boolean; network: NetworkStatus; profiles: Profiles; t: Messages
}) {
  const [search, setSearch] = useState('')
  const [tag, setTag] = useState('')
  const tags = [...new Set(offers.flatMap(record => record.body.tags))].sort((a, b) => a.localeCompare(b))
  const visibleTag = tags.includes(tag) ? tag : ''
  const query = search.trim().toLowerCase()
  const filtered = offers.filter(({ body }) => matchesOffer(body, query, visibleTag, providerName(body, profiles, t)))
  return <>
    <Heading title={own ? t.mine : t.homeTitle}>
      {!own && <p>{t.homeIntro}</p>}
      <a class="button primary" data-testid="new-offer" href="#/new"><Plus size={17} aria-hidden="true" />{t.newOffer}</a>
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
    </ul> : offers.length || own ? <EmptyState icon={offers.length ? Search : Store} title={offers.length ? t.noResults : t.noMine} />
      : <NoOffersReceived network={network} t={t} />}
  </>
}

/** Offers only arrive from connected peers, so an empty list never proves that nobody has published one. */
function NoOffersReceived({ network, t }: { network: NetworkStatus; t: Messages }) {
  const joined = network.state === 'joined'
  const [icon, title, body] = network.state === 'joining' ? [Radio, t.connectingCatalog]
    : !joined ? [WifiOff, t.offlineCatalog]
    : network.peers ? [Box, t.noOffersTitle, t.noOffersBody] : [Radio, t.noPeersTitle, t.noPeersBody]
  return <div role="status">
    <EmptyState icon={icon} title={title}>
      {body && <p>{body}</p>}
      <div class="actions">
        {joined && <button type="button" onClick={() => location.reload()}><RefreshCw size={16} aria-hidden="true" />{t.recheckOffers}</button>}
        <a class="button" href="#/sample"><BookOpen size={16} aria-hidden="true" />{t.sample}</a>
      </div>
    </EmptyState>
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

export function OfferDetail({ record, owner, agreement, paired, busy, profiles, t, request, remove }: {
  record: ListedOffer; owner: boolean; agreement?: Rental['status']; paired: boolean; busy: boolean; profiles: Profiles; t: Messages
  request(record: ListedOffer): void; remove(): void
}) {
  const [confirmation, setConfirmation] = useState<{ record: ListedOffer; open: boolean }>()
  const close = () => setConfirmation(current => current && { ...current, open: false })
  const offer = record.body
  return <>
    <a class="back" href="#/"><ArrowLeft size={16} aria-hidden="true" />{t.back}</a>
    <Heading title={offer.title}><p class="preline">{offer.description}</p></Heading>
    {offer.tags.length > 0 && <ul class="tags">{offer.tags.map(tag => <li key={tag}>{tag}</li>)}</ul>}
    <div class="panel detail">
      <PartyProfile did={offer.providerDid} label={t.provider} profiles={profiles} fallbackName={offer.providerName} t={t} />
      <OfferTerms offer={offer} t={t} />
      <div class="actions">
        {owner ? <>
          <a class="button primary" href={'#/edit/' + record.recordId}>{t.edit}</a>
          <button type="button" disabled={busy} onClick={() => { if (window.confirm(t.confirmRemove)) remove() }}>{t.remove}</button>
        </> : <>
          {agreement && <>
            <span class={'state offer-state ' + agreement}>{t[agreement]}</span>
            <a class="button primary" href="#/agreements">{t.viewAgreement}</a>
          </>}
          {agreement !== 'pending' && <button type="button" class={agreement ? undefined : 'primary'} disabled={busy || !paired}
            data-testid="request-agreement" onClick={() => setConfirmation({ record, open: true })}>{agreement ? t.requestAgain : t.request}</button>}
        </>}
      </div>
      {!owner && !paired && agreement !== 'pending' && <section class="pairing-needed" role="note" aria-label={t.pairingNeededTitle}>
        <h3>{t.pairingNeededTitle}</h3>
        <p>{t.pairingNeededBody}</p>
        <ol>
          <li>{t.pairingStep1}</li>
          <li>{t.pairingStep2}</li>
          <li>{t.pairingStep3}</li>
        </ol>
        <a class="button" href="#/profile">{t.openProfile}</a>
      </section>}
    </div>
    {confirmation && <AgreementConfirmation open={confirmation.open} kind="request"
      offer={confirmation.record.body} did={confirmation.record.body.providerDid}
      profiles={profiles} t={t} disabled={busy || agreement === 'pending'} close={close} confirm={() => {
        close()
        request(confirmation.record)
      }} />}
  </>
}
