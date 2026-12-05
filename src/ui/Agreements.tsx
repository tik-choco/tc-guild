import { useState } from 'preact/hooks'
import type { Messages } from '../i18n'
import type { LocalRental } from '../lib/market'
import type { Lang, ListedOffer } from '../lib/offers'
import type { ProfileDirectory } from '../lib/profiles'
import { Chat } from './Chat'
import { CopyField, Heading } from './common'
import { OfferTerms } from './Offers'

function TrialControls({ entry, t, lang }: { entry: LocalRental; t: Messages; lang: Lang }) {
  const [modelId, setModelId] = useState<string>()
  const { roomId, rental } = entry
  if (!roomId) return <p class="muted">{t.roomWaiting}</p>
  const models = rental.offer.body.models
  return <>
    <div class="room-bar">
      <CopyField label={t.roomId} value={roomId} t={t} />
      <form class="room-model" onSubmit={event => {
        event.preventDefault()
        const model = String(new FormData(event.currentTarget).get('model') ?? '')
        setModelId(model)
      }}>
        <label>{t.modelName}<select name="model">
          {models.map(model => <option key={model.name}>{model.name}</option>)}
          <option value="">{t.noModels}</option>
        </select></label>
        <button type="submit" class="primary">{t.tryChat}</button>
      </form>
    </div>
    {modelId !== undefined && <Chat key={modelId} roomId={roomId} model={modelId} lang={lang} t={t} />}
  </>
}

export function Agreements({ incoming, entries, offers, hasRoom, profiles, busy, lang, t, decide }: {
  incoming: boolean; entries: LocalRental[]; offers: ListedOffer[]; hasRoom(key: string): boolean
  profiles: Pick<ProfileDirectory, 'rootFor'>
  busy: boolean; lang: Lang; t: Messages; decide(id: string, choice: 'accept' | 'reject'): void
}) {
  const [filter, setFilter] = useState('')
  const visible = entries.filter(({ rental }) => !filter || rental.status === filter)
  return <>
    <Heading title={incoming ? t.inbox : t.agreements} />
    {entries.length > 0 && <div class="filters">
      {(['', 'pending', 'formed', 'rejected'] as const).map(status =>
        <button type="button" key={status} aria-pressed={status === filter}
          onClick={() => setFilter(status)}>{status ? t[status] : t.all}</button>)}
    </div>}
    {visible.length ? <div class="agreement-list">
      {visible.map(entry => {
        const { rental } = entry
        const offer = rental.offer.body
        const key = rental.offer.recordId
        const current = offers.some(record => record.recordId === key)
        const configured = hasRoom(key)
        const otherParty = incoming ? rental.context.consumer : rental.context.provider
        const root = profiles.rootFor(otherParty)
        return <article class={'panel agreement ' + rental.status} key={rental.context.id}>
          <span class="state">{t[rental.status]}</span>
          <h2>{offer.title}</h2>
          <dl class="metadata">
            <div><dt>{incoming ? t.consumer : t.provider}</dt><dd><code>{otherParty}</code></dd></div>
            {root && <div><dt>{t.verifiedPerson}</dt><dd><code>{root}</code></dd></div>}
            <div><dt>{t.agreementId}</dt><dd><code>{rental.context.id}</code></dd></div>
          </dl>
          <section class="agreement-terms" aria-label={t.snapshot}>
            <p class="muted">{t.snapshot}</p>
            <p class="preline">{offer.description}</p>
            <OfferTerms offer={offer} t={t} />
          </section>
          {incoming && rental.status === 'pending' && <>
            <div class="actions">
              <button type="button" class="primary" onClick={() => decide(rental.context.id, 'accept')}
                disabled={busy || !configured}>{t.approve}</button>
              <button type="button" onClick={() => decide(rental.context.id, 'reject')} disabled={busy}>{t.reject}</button>
            </div>
            {!configured && (current
              ? <a href={'#/edit/' + key}>{t.configureRoom}</a>
              : <p class="muted">{t.offerUnavailable}</p>)}
          </>}
          {!incoming && rental.status === 'pending' && <p class="muted">{t.pendingHint}</p>}
          {!incoming && rental.status === 'formed' && <TrialControls entry={entry} t={t} lang={lang} />}
        </article>
      })}
    </div> : <p class="empty">{entries.length ? t.noMatchingAgreements : incoming ? t.noInbox : t.noAgreements}</p>}
  </>
}
