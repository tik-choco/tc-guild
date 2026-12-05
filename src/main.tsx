import { BUS_VERSION } from '@tik-choco/mistseed/bus'
import { SHARED_DELEGATION_KEY, SHARED_IDENTITY_CID_KEY } from '@tik-choco/mistseed/identity'
import { writeAppManifest } from '@tik-choco/mistseed/manifest'
import { USER_PROFILE_TOPIC } from '@tik-choco/mistseed/profile'
import { LLM_CONFIG_KEY } from '@tik-choco/mistai/llm-config'
import { render } from 'preact'
import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { loadIdentity } from './crypto/identity'
import { errorText, messages } from './i18n'
import { configureAiSettings } from './lib/ai'
import { appName, configureGuildNode } from './lib/mistClient'
import { openProfiles } from './lib/profiles'
import type { ProfileDirectory } from './lib/profiles'
import { openMarket } from './lib/market'
import type { Market } from './lib/market'
import { Agreements } from './ui/Agreements'
import { Heading } from './ui/common'
import { pages, useHashRoute } from './ui/navigation'
import { Catalog, OfferDetail, OfferForm } from './ui/Offers'
import { Profile } from './ui/Profile'
import { getSettings, persistSettings, Preferences } from './ui/Settings'
import type { Settings } from './ui/Settings'
import './styles.css'

type View = Parameters<Parameters<typeof openMarket>[1]>[0]

function App() {
  const route = useHashRoute()
  const [settings, setSettings] = useState(getSettings)
  const [market, setMarket] = useState<Market>()
  const [view, setView] = useState<View>()
  const [profiles, setProfiles] = useState<ProfileDirectory>()
  const [, profileChanged] = useState(0)
  const [did, setDid] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<{ error: unknown }>()
  const [bootFailure, setBootFailure] = useState<{ error: unknown }>()
  const t = messages[settings.lang]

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
    document.documentElement.dataset.theme = settings.theme
  }, [settings.lang, settings.theme])

  useEffect(() => setIssue(undefined), [route])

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
  const network = view?.network
  const offer = 'key' in route ? offers.find(record => record.recordId === route.key) : undefined
  const active = route.page === 'offer' ? 'browse' : route.page === 'new' || route.page === 'edit' ? 'mine' : route.page

  let content: ComponentChildren
  if (bootFailure) content = <p class="error" role="alert">{errorText(t, bootFailure.error)}</p>
  else if (!market || !view || !profiles) content = <p role="status">{t.loading}</p>
  else if (route.page === 'browse' || route.page === 'mine') {
    content = <Catalog key={route.page} offers={route.page === 'mine' ? own : offers} own={route.page === 'mine'} profiles={profiles} t={t} />
  } else if (route.page === 'new' || (route.page === 'edit' && offer?.fromId === did)) {
    const key = route.page === 'edit' ? route.key : undefined
    content = <OfferForm key={key ?? 'new'} offer={offer?.body} room={key ? market.getRoom(key) : ''} language={settings.lang}
      busy={busy} t={t} save={(input, room) => run(async () => {
        location.hash = '/offer/' + await market.save(input, profiles.find(did)?.body.displayName ?? '', room, key)
      })} />
  } else if (route.page === 'offer' && offer) {
    const pending = rentals.some(({ rental }) => rental.context.consumer === did && rental.status === 'pending'
      && rental.offer.recordId === route.key)
    content = <OfferDetail record={offer} owner={offer.fromId === did} pending={pending} busy={busy} profiles={profiles} t={t}
      request={() => run(async () => { await market.request(offer); location.hash = '/agreements' })}
      remove={() => run(async () => { await market.remove(route.key); location.hash = '/mine' })} />
  } else if (route.page === 'inbox' || route.page === 'agreements') {
    const incoming = route.page === 'inbox'
    content = <Agreements key={route.page} incoming={incoming} entries={rentals.filter(({ rental }) =>
      (incoming ? rental.context.provider : rental.context.consumer) === did)} offers={offers} hasRoom={key => !!market.getRoom(key)}
      profiles={profiles} busy={busy} lang={settings.lang} t={t} decide={(id, choice) => run(() => market.decide(id, choice))} />
  } else if (route.page === 'profile') content = <Profile profiles={profiles} did={did} lang={settings.lang} t={t} />
  else if (route.page === 'settings') content = <Preferences current={settings} t={t} update={update} />
  else content = <Heading title={t.missing}><a href="#/">{t.back}</a></Heading>

  return <>
    <header class="site-head">
      <div class="nav-wrap">
        <a href="#/" class="brand">TC Guild</a>
        <nav aria-label="TC Guild">
          {pages.map(page => <a href={page === 'browse' ? '#/' : '#/' + page} key={page}
            aria-current={active === page ? 'page' : undefined}>{t[page]}</a>)}
        </nav>
      </div>
    </header>
    <main class="wrap">
      {issue && <p class="error" role="alert">{errorText(t, issue.error)}</p>}
      {content}
    </main>
    {network && <footer class="site-footer wrap">
      <p role="status"><span class={'connection-dot ' + network.state} aria-hidden="true" />
        {t[network.state]}{network.state === 'joined' && ' · ' + network.peers + ' ' + t.peers}</p>
    </footer>}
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
