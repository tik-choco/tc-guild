import { BUS_VERSION } from '@tik-choco/mistseed/bus'
import { SHARED_DELEGATION_KEY, SHARED_IDENTITY_CID_KEY } from '@tik-choco/mistseed/identity'
import { writeAppManifest } from '@tik-choco/mistseed/manifest'
import { USER_PROFILE_TOPIC } from '@tik-choco/mistseed/profile'
import { LLM_CONFIG_KEY } from '@tik-choco/mistai/llm-config'
import { render } from 'preact'
import type { ComponentChildren } from 'preact'
import { useCallback, useEffect, useMemo, useState } from 'preact/hooks'
import { loadIdentity } from './crypto/identity'
import { errorText, messages } from './i18n'
import { configureAiSettings } from './lib/ai'
import { useAgentTools } from './lib/agent-tools/provider'
import { createApprovalGate, readReview, reviewTarget } from './lib/agent-tools/review'
import type { Decision } from './lib/agent-tools/review'
import { guildTools } from './lib/agent-tools/tools'
import { appName, configureGuildNode } from './lib/mistClient'
import { openProfiles } from './lib/profiles'
import type { ProfileDirectory } from './lib/profiles'
import { openMarket } from './lib/market'
import type { Market } from './lib/market'
import { AgentSettings } from './ui/AgentSettings'
import { Agreements } from './ui/Agreements'
import type { AgreementNotice } from './ui/agreementState'
import { AppHeader } from './ui/AppHeader'
import { Heading, Toast } from './ui/common'
import { McpConfirmation, McpSettings } from './ui/McpSettings'
import { useHashRoute } from './ui/navigation'
import { offerDraftKey } from './ui/offerDraft'
import { OfferForm } from './ui/OfferForm'
import { Catalog, OfferDetail, SampleOffer } from './ui/Offers'
import { markOnboardingDone, Onboarding, shouldShowOnboarding } from './ui/Onboarding'
import { Profile } from './ui/Profile'
import { getSettings, persistSettings, Preferences, settingsKey, useAiNetwork, useDarkTheme } from './ui/Settings'
import type { Settings } from './ui/Settings'
import { useAgreementActivity } from './ui/useAgreementActivity'
import './styles.css'

type View = Parameters<Parameters<typeof openMarket>[1]>[0]
type Notice = AgreementNotice | 'offerSaved'

function App() {
  const { route, returnTo } = useHashRoute()
  const [settings, setSettings] = useState(getSettings)
  const [market, setMarket] = useState<Market>()
  const [view, setView] = useState<View>()
  const [profiles, setProfiles] = useState<ProfileDirectory>()
  const [, profileChanged] = useState(0)
  const [did, setDid] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<{ error: unknown }>()
  const [notices, setNotices] = useState<Notice[]>([])
  const [bootFailure, setBootFailure] = useState<{ error: unknown }>()
  const [onboarding, setOnboarding] = useState(shouldShowOnboarding)
  const t = messages[settings.lang]
  const dark = useDarkTheme(settings.theme)
  const ai = useAiNetwork(route.page === 'settings' && route.tab === 'ai')
  const notify = useCallback((notice: Notice) => {
    setNotices(current => current.includes(notice) ? current : [...current, notice])
  }, [])
  const badges = useAgreementActivity(did, view?.rentals, route.page === 'agreements', notify)
  const notice = notices[0]
  const dismissNotice = useCallback(() => setNotices(current => current.slice(1)), [])
  // What an agent-requested signature would show right now, read from the live market rather than the last render.
  const liveReview = useCallback((id: string, choice: Decision) =>
    market && readReview(id, choice, market.snapshot().rentals, did, profiles, market.getRoom), [market, did, profiles])
  const gate = useMemo(createApprovalGate, [])
  const tools = useMemo(() => market && profiles && guildTools({
    market, did, displayName: id => profiles.find(id)?.body.displayName ?? '',
    authorize: (id, choice, signal) => gate.redeem(signal, liveReview(id, choice)?.fingerprint),
  }), [market, did, profiles, gate, liveReview])
  const agentTools = useAgentTools(tools, settings.mcpEnabled, settings.mcpWrites,
    { gate, fingerprint: (id, choice) => liveReview(id, choice)?.fingerprint })

  useEffect(() => {
    let cancelled = false
    let opened: Market | undefined
    let directory: ProfileDirectory | undefined
    let lastProfile: string | undefined
    void loadIdentity().then(async signer => {
      if (cancelled) return
      setDid(signer.did)
      directory = openProfiles(signer, () => {
        if (cancelled) return
        profileChanged(version => version + 1)
        const signature = directory?.currentRecord()?.signature
        if (signature !== lastProfile) {
          lastProfile = signature
          opened?.publishProfile()
        }
      })
      setProfiles(directory)
      opened = await openMarket(signer, next => { if (!cancelled) setView(next) }, () => {
        if (!cancelled) setIssue({ error: undefined })
      }, directory)
      if (cancelled) opened.dispose()
      else setMarket(opened)
    }).catch(error => {
      directory?.dispose()
      if (!cancelled) setBootFailure({ error })
    })
    return () => { cancelled = true; opened?.dispose(); directory?.dispose() }
  }, [])

  useEffect(() => {
    document.documentElement.lang = settings.lang
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [settings.lang, dark])

  useEffect(() => {
    const count = badges.inbox + badges.agreements
    document.title = count ? '(' + count + ') TC Guild' : 'TC Guild'
  }, [badges.inbox, badges.agreements])

  useEffect(() => {
    if (!notice || issue) return
    const timer = setTimeout(dismissNotice, 5000)
    return () => clearTimeout(timer)
  }, [notice, issue, dismissNotice])

  useEffect(() => setIssue(undefined), [route])
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === settingsKey || event.key === null)) setSettings(getSettings())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  function update(next: Settings) {
    try {
      persistSettings(next)
      setSettings(next)
      return true
    } catch (error) {
      setIssue({ error })
      return false
    }
  }

  function run(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setIssue(undefined)
    void action().catch(error => setIssue({ error })).finally(() => setBusy(false))
  }

  const offers = view?.offers ?? []
  const own = offers.filter(offer => offer.fromId === did)
  const rentals = view?.rentals ?? []
  const approval = agentTools.approval
  const approvalTarget = approval && reviewTarget(approval.request.name, approval.request.arguments)
  const approvalReview = approvalTarget && liveReview(approvalTarget.id, approvalTarget.choice)
  const network = view?.network
  const offer = 'key' in route ? offers.find(record => record.recordId === route.key) : undefined
  const active = route.page === 'offer' || route.page === 'sample' ? 'browse'
    : route.page === 'new' || route.page === 'edit' ? 'mine' : route.page === 'missing' ? undefined : route.page

  let content: ComponentChildren
  if (route.page === 'sample') content = <SampleOffer t={t} />
  else if (route.page === 'settings') content = <Preferences current={settings} tab={route.tab} t={t} update={update} returnTo={returnTo}
    showGuide={() => setOnboarding(true)} mcp={<McpSettings current={settings} update={update} runtime={agentTools} tools={tools} />}
    agent={<AgentSettings market={market} status={view?.agent} t={t} />} />
  else if (bootFailure) content = <p class="error" role="alert">{errorText(t, bootFailure.error)}</p>
  else if (!market || !view || !profiles) content = <p role="status">{t.loading}</p>
  else if (route.page === 'browse' || route.page === 'mine') {
    content = <Catalog key={route.page} offers={route.page === 'mine' ? own : offers} own={route.page === 'mine'}
      network={view.network} profiles={profiles} t={t} />
  } else if (route.page === 'new' || (route.page === 'edit' && offer?.fromId === did)) {
    const key = route.page === 'edit' ? route.key : undefined
    content = <OfferForm key={key ?? 'new'} offer={offer?.body} version={offer?.signature} room={key ? market.getRoom(key) : ''}
      language={settings.lang} draftKey={offerDraftKey(key)} did={did} profiles={profiles} ai={ai} t={t} save={async (input, room, displayName) => {
        location.hash = '/offer/' + await market.save(input, displayName, room, key)
        notify('offerSaved')
      }} />
  } else if (route.page === 'offer' && offer) {
    const related = rentals.filter(({ rental }) => rental.context.consumerLeaf === did && rental.offer.recordId === route.key)
    const agreement = (related.find(({ rental }) => rental.status === 'pending') ?? related[0])?.rental.status
    content = <OfferDetail record={offer} owner={offer.fromId === did} agreement={agreement} paired={!!profiles.delegation()}
      busy={busy} profiles={profiles} t={t}
      request={record => run(async () => { await market.request(record); location.hash = '/agreements' })}
      remove={() => run(async () => { await market.remove(route.key); location.hash = '/mine' })} />
  } else if (route.page === 'inbox' || route.page === 'agreements') {
    const incoming = route.page === 'inbox'
    content = <Agreements key={route.page} incoming={incoming} entries={rentals.filter(({ rental }) =>
      (incoming ? rental.context.provider : rental.context.consumerLeaf) === did)} offers={offers} hasRoom={key => !!market.getRoom(key)}
      profiles={profiles} busy={busy} lang={settings.lang} t={t} agent={view.agent}
      decide={(id, choice) => run(() => market.decide(id, choice))} cancel={id => run(() => market.cancel(id))} />
  } else if (route.page === 'profile') content = <Profile profiles={profiles} did={did} lang={settings.lang} t={t} />
  else content = <Heading title={t.missing}><a href="#/">{t.back}</a></Heading>

  return <>
    <AppHeader active={active} badges={badges} dark={dark} t={t} toggleTheme={() => update({ ...settings, theme: dark ? 'light' : 'dark' })} />
    <main class="wrap">
      <div class="pane-enter" key={'key' in route ? route.page + route.key : route.page}>{content}</div>
    </main>
    {network && <footer class="site-footer wrap">
      <p role="status"><span class={'connection-dot ' + network.state} aria-hidden="true" />
        {t[network.state]}{network.state === 'joined' && ' · ' + network.peers + ' ' + t.peers}</p>
    </footer>}
    {issue ? <Toast error text={errorText(t, issue.error)} closeLabel={t.close} close={() => setIssue(undefined)} />
      : notice && <Toast key={notice} text={t[notice]} closeLabel={t.close} close={dismissNotice} />}
    <Onboarding open={onboarding} t={t} close={() => { markOnboardingDone(); setOnboarding(false) }} />
    <McpConfirmation approval={approval} review={approvalReview} lang={settings.lang} />
  </>
}

configureGuildNode()
configureAiSettings()
writeAppManifest({
  app: appName, version: '0.1.0', busVersion: BUS_VERSION,
  publishes: [USER_PROFILE_TOPIC], consumes: [USER_PROFILE_TOPIC],
  reads: [SHARED_IDENTITY_CID_KEY, SHARED_DELEGATION_KEY, LLM_CONFIG_KEY],
})

render(<App />, document.getElementById('app')!)
