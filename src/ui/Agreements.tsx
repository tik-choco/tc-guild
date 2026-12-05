import { useState } from 'preact/hooks'
import { ClipboardCheck, Inbox, MessageCircle } from 'lucide-preact'
import { createMemoryLlmConfigStore, networkProviderBaseUrl } from '@tik-choco/mistai/llm-config'
import { LlmEnvironmentProvider, ModelPicker } from '@tik-choco/mistai/preact'
import type { ModelRefV1 } from '@tik-choco/mistai/llm-config'
import type { Messages } from '../i18n'
import type { LocalRental } from '../lib/market'
import type { Lang, ListedOffer } from '../lib/offers'
import type { ProfileDirectory } from '../lib/profiles'
import { Chat } from './Chat'
import { CopyField, EmptyState, Heading } from './common'
import { OfferTerms } from './Offers'

function TrialControls({ entry, t, lang }: { entry: LocalRental; t: Messages; lang: Lang }) {
  const [store] = useState(() => createMemoryLlmConfigStore())
  const [selected, setSelected] = useState<ModelRefV1 | undefined>(() => {
    const model = entry.rental.offer.body.models[0]?.name
    return model ? { providerId: 'agreement', model } : undefined
  })
  const [modelId, setModelId] = useState<string>()
  const { roomId, rental } = entry
  if (!roomId) return <p class="muted">{t.roomWaiting}</p>
  const provider = {
    id: 'agreement', label: 'AI Network', baseUrl: networkProviderBaseUrl(roomId), apiKey: '',
    models: rental.offer.body.models.map(model => model.name),
  }
  return <>
    <div class="room-bar">
      <CopyField label={t.roomId} value={roomId} t={t} />
      <form class="room-model" onSubmit={event => {
        event.preventDefault()
        setModelId(selected?.model ?? '')
      }}>
        <div class="trial-picker">
          <span>{t.modelName}</span>
          <LlmEnvironmentProvider store={store}>
            <ModelPicker providers={[provider]} recent={[]} value={selected} onChange={setSelected}
              label={t.modelName} clearLabel={t.noModels} />
          </LlmEnvironmentProvider>
        </div>
        <button type="submit" class="primary"><MessageCircle size={16} aria-hidden="true" />{t.tryChat}</button>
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
    </div> : <EmptyState icon={incoming ? Inbox : ClipboardCheck} title={entries.length ? t.noMatchingAgreements : incoming ? t.noInbox : t.noAgreements}>
      {!incoming && !entries.length && <a class="button" href="#/">{t.startBrowsing}</a>}
    </EmptyState>}
  </>
}
