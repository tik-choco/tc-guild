import { useState } from 'preact/hooks'
import { Check, Circle, ClipboardCheck, Inbox, MessageCircle, X } from 'lucide-preact'
import { createMemoryLlmConfigStore, networkProviderBaseUrl } from '@tik-choco/mistai/llm-config'
import { LlmEnvironmentProvider, ModelPicker } from '@tik-choco/mistai/preact'
import type { ModelRefV1 } from '@tik-choco/mistai/llm-config'
import type { Messages } from '../i18n'
import type { AgentStatus, LocalRental } from '../lib/market'
import type { Lang, ListedOffer } from '../lib/offers'
import type { ProfileDirectory } from '../lib/profiles'
import { agreementSteps } from './agreementState'
import { AgreementConfirmation, OfferTerms } from './AgreementConfirmation'
import { Chat } from './Chat'
import { CopyButton, EmptyState, Heading } from './common'
import { PartyProfile } from './Profile'
import { UsageStatus } from './UsageStatus'

function TrialControls({ entry, t, lang, roomId }: { entry: LocalRental; t: Messages; lang: Lang; roomId: string }) {
  const [store] = useState(() => createMemoryLlmConfigStore())
  const [selected, setSelected] = useState<ModelRefV1 | undefined>(() => {
    const model = entry.rental.offer.body.models[0]?.name
    return model ? { providerId: 'agreement', model } : undefined
  })
  const [modelId, setModelId] = useState<string>()
  const provider = {
    id: 'agreement', label: 'AI Network', baseUrl: networkProviderBaseUrl(roomId), apiKey: '',
    models: entry.rental.offer.body.models.map(model => model.name),
  }
  return <>
    <section class="room-bar" aria-label={t.connection}>
      <h3>{t.connection}</h3>
      <div class="room-info">
        <span>{t.roomId}</span>
        <code>{roomId}</code>
        <CopyButton value={roomId} label={t.roomId} t={t} />
      </div>
      <form class="room-model" onSubmit={event => {
        event.preventDefault()
        setModelId(selected?.model ?? '')
      }}>
        <div class="trial-picker mistai-surface">
          <span>{t.modelName}</span>
          <LlmEnvironmentProvider store={store}>
            <ModelPicker providers={[provider]} recent={[]} value={selected} onChange={setSelected}
              label={t.modelName} clearLabel={t.noModels} />
          </LlmEnvironmentProvider>
        </div>
        <button type="submit" class="primary" data-testid="try-chat"><MessageCircle size={16} aria-hidden="true" />{t.tryChat}</button>
      </form>
    </section>
    {modelId !== undefined && <Chat key={modelId} roomId={roomId} model={modelId} lang={lang} t={t} />}
  </>
}

function AgreementProgress({ entry, incoming, t }: { entry: LocalRental; incoming: boolean; t: Messages }) {
  return <ol class="agreement-progress" aria-label={t.progress}>
    {agreementSteps(entry, incoming).map(({ label, state, hint }) => {
      const Icon = state === 'done' ? Check : state === 'stopped' ? X : Circle
      return <li key={label} data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
        <span class="step-icon"><Icon size={14} aria-hidden="true" /></span>
        <div>
          {state === 'done' && <span class="sr-only">{t.stepDone} · </span>}
          {state === 'waiting' && <span class="sr-only">{t.stepWaiting} · </span>}
          <span>{t[label]}</span>
          {hint && <small>{t[hint]}</small>}
        </div>
      </li>
    })}
  </ol>
}

export function Agreements({ incoming, entries, offers, hasRoom, profiles, busy, lang, t, agent, decide, cancel }: {
  incoming: boolean; entries: LocalRental[]; offers: ListedOffer[]; hasRoom(key: string): boolean
  profiles: Pick<ProfileDirectory, 'find' | 'rootFor'>
  busy: boolean; lang: Lang; t: Messages; agent: AgentStatus
  decide(id: string, choice: 'accept' | 'reject'): void; cancel(id: string): void
}) {
  const [filter, setFilter] = useState('')
  const [confirmation, setConfirmation] = useState<{ id: string; choice: 'accept' | 'reject'; open: boolean }>()
  const visible = entries.filter(({ rental }) => !filter || rental.status === filter)
  const confirming = confirmation && entries.find(({ rental }) => rental.context.id === confirmation.id)?.rental
  const close = () => setConfirmation(current => current && { ...current, open: false })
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
        return <article class={'panel agreement ' + rental.status} key={rental.context.id}>
          <span class="state">{t[rental.status]}</span>
          <h2>{offer.title}</h2>
          <PartyProfile did={incoming ? rental.context.consumerLeaf : rental.context.provider}
            label={incoming ? t.consumer : t.provider} profiles={profiles}
            fallbackName={incoming ? undefined : offer.providerName} t={t} />
          <AgreementProgress entry={entry} incoming={incoming} t={t} />
          {rental.status === 'formed' && <UsageStatus entry={entry} incoming={incoming} agent={agent} lang={lang} t={t} cancel={cancel} />}
          <section class="agreement-terms" aria-label={t.snapshot}>
            <p class="muted">{t.snapshot}</p>
            <p class="preline">{offer.description}</p>
            <OfferTerms offer={offer} t={t} />
          </section>
          {incoming && rental.status === 'pending' && <>
            <div class="actions">
              <button type="button" class="primary" data-testid="approve-request" disabled={busy || !configured}
                onClick={() => setConfirmation({ id: rental.context.id, choice: 'accept', open: true })}>{t.approve}</button>
              <button type="button" data-testid="reject-request" disabled={busy}
                onClick={() => setConfirmation({ id: rental.context.id, choice: 'reject', open: true })}>{t.reject}</button>
            </div>
            {!configured && (current
              ? <p><a href={'#/edit/' + key}>{t.configureRoom}</a></p>
              : <p class="muted">{t.offerUnavailable}</p>)}
          </>}
          {!incoming && rental.status === 'formed' && entry.roomId && <TrialControls entry={entry} t={t} lang={lang} roomId={entry.roomId} />}
          <details class="agreement-details">
            <summary>{t.details}</summary>
            <div><span>{t.agreementId}</span><code>{rental.context.id}</code>
              <CopyButton value={rental.context.id} label={t.agreementId} t={t} compact />
            </div>
          </details>
        </article>
      })}
    </div> : <EmptyState icon={incoming ? Inbox : ClipboardCheck} title={entries.length ? t.noMatchingAgreements : incoming ? t.noInbox : t.noAgreements}>
      {!incoming && !entries.length && <a class="button" href="#/">{t.startBrowsing}</a>}
    </EmptyState>}
    {confirmation && confirming && <AgreementConfirmation open={confirmation.open} kind={confirmation.choice} offer={confirming.offer.body}
      did={confirming.context.consumerLeaf} profiles={profiles} t={t} close={close}
      disabled={busy || confirming.status !== 'pending' || (confirmation.choice === 'accept' && !hasRoom(confirming.offer.recordId))}
      confirm={() => {
        close()
        decide(confirmation.id, confirmation.choice)
      }} />}
  </>
}
