import { render } from 'preact'
import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { loadIdentity } from './crypto/identity'
import { errorText, messages } from './i18n'
import { openMarket } from './lib/market'
import type { Market } from './lib/market'
import { offerKey } from './lib/offers'
import { Agreements } from './ui/Agreements'
import { Heading } from './ui/common'
import { pages, useHashRoute } from './ui/navigation'
import { Catalog, OfferDetail, OfferForm } from './ui/Offers'
import { getSettings, persistSettings, Preferences, Profile } from './ui/Settings'
import type { Settings } from './ui/Settings'
import './styles.css'

type View = Parameters<Parameters<typeof openMarket>[1]>[0]

function App() {
  const route = useHashRoute()
  const [settings, setSettings] = useState(getSettings)
  const [market, setMarket] = useState<Market>()
  const [view, setView] = useState<View>()
  const [did, setDid] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<{ error: unknown }>()
  const [bootFailure, setBootFailure] = useState<{ error: unknown }>()
  const t = messages[settings.lang]

  useEffect(() => {
    let cancelled = false
    let opened: Market | undefined
    void loadIdentity().then(async signer => {
      if (cancelled) return
      setDid(signer.did)
      opened = await openMarket(signer, next => { if (!cancelled) setView(next) }, () => {
        if (!cancelled) setIssue({ error: undefined })
      })
      if (cancelled) opened.dispose()
      else setMarket(opened)
    }).catch(error => { if (!cancelled) setBootFailure({ error }) })
    return () => { cancelled = true; opened?.dispose() }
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
  const own = offers.filter(offer => offer.from === did)
  const rentals = view?.rentals ?? []
  const network = view?.network
  const offer = 'key' in route ? offers.find(record => offerKey(record.payload) === route.key) : undefined
  const active = route.page === 'offer' ? 'browse' : route.page === 'new' || route.page === 'edit' ? 'mine' : route.page

  let content: ComponentChildren
  if (bootFailure) content = <p class="error" role="alert">{errorText(t, bootFailure.error)}</p>
  else if (!market || !view) content = <p role="status">{t.loading}</p>
  else if (route.page === 'browse' || route.page === 'mine') {
    content = <Catalog key={route.page} offers={route.page === 'mine' ? own : offers} own={route.page === 'mine'} t={t} />
  } else if (route.page === 'new' || (route.page === 'edit' && offer?.from === did)) {
    const key = route.page === 'edit' ? route.key : undefined
    content = <OfferForm key={key ?? 'new'} offer={offer?.payload} room={key ? market.getRoom(key) : ''} language={settings.lang}
      busy={busy} t={t} save={(input, room) => run(async () => {
        location.hash = '/offer/' + await market.save(input, settings.displayName, room, key)
      })} />
  } else if (route.page === 'offer' && offer) {
    const pending = rentals.some(({ rental }) => rental.context.consumer === did && rental.status === 'pending'
      && offerKey(rental.offer.payload) === route.key)
    content = <OfferDetail record={offer} owner={offer.from === did} pending={pending} busy={busy} t={t}
      request={() => run(async () => { await market.request(offer); location.hash = '/agreements' })}
      remove={() => run(async () => { await market.remove(route.key); location.hash = '/mine' })} />
  } else if (route.page === 'inbox' || route.page === 'agreements') {
    const incoming = route.page === 'inbox'
    content = <Agreements key={route.page} incoming={incoming} entries={rentals.filter(({ rental }) =>
      (incoming ? rental.context.provider : rental.context.consumer) === did)} offers={offers} hasRoom={key => !!market.getRoom(key)}
      busy={busy} lang={settings.lang} t={t} decide={(id, choice) => run(() => market.decide(id, choice))} />
  } else if (route.page === 'profile') content = <Profile current={settings} did={did} t={t} update={update} />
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

render(<App />, document.getElementById('app')!)
