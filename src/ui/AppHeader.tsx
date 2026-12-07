import { AudioLines, ClipboardCheck, House, Inbox, Moon, Search, Settings2, Store, Sun, UserRound, Waypoints } from 'lucide-preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import type { Messages } from '../i18n'
import { pages } from './navigation'
import type { Page } from './navigation'

/** TC Home is published on GitHub Pages, not next to TC Guild, so it is linked by its absolute URL. */
export const tcHomeUrl = 'https://tik-choco.github.io/tc-home/'

const icons = { browse: Search, mine: Store, inbox: Inbox, agreements: ClipboardCheck, profile: UserRound, settings: Settings2 }

export function AppHeader({ active, badges, dark, t, toggleTheme }: {
  active?: Page; badges: { inbox: number; agreements: number }; dark: boolean; t: Messages; toggleTheme(): void
}) {
  const tabs = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const nav = tabs.current
    if (!nav) return
    const selected = nav.querySelector<HTMLElement>('[aria-current="page"]')
    function position() {
      if (!nav || !selected) return
      nav.style.setProperty('--tab-left', selected.offsetLeft + 'px')
      nav.style.setProperty('--tab-width', selected.offsetWidth + 'px')
      if (selected.offsetLeft < nav.scrollLeft || selected.offsetLeft + selected.offsetWidth > nav.scrollLeft + nav.clientWidth) {
        nav.scrollLeft = selected.offsetLeft - (nav.clientWidth - selected.offsetWidth) / 2
      }
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(nav)
    for (const link of nav.querySelectorAll('a')) observer.observe(link)
    return () => observer.disconnect()
  }, [active, t])

  const themeAction = dark ? t.toLight : t.toDark
  return <header class="app-header">
    <a href="#/" class="app-header-brand"><Waypoints size={21} aria-hidden="true" />TC Guild</a>
    <nav ref={tabs} class="app-tabs" aria-label="TC Guild">
      {pages.map(page => {
        const Icon = icons[page]
        const count = page === 'inbox' || page === 'agreements' ? badges[page] : 0
        const label = count ? t[page] + ' · ' + (page === 'inbox' ? t.pendingCount : t.unreadCount).replace('{count}', String(count)) : t[page]
        return <a href={page === 'browse' ? '#/' : '#/' + page} key={page} class="app-tab"
          aria-label={label} title={label} aria-current={active === page ? 'page' : undefined}>
          <Icon size={17} aria-hidden="true" /><span class="tab-label">{t[page]}</span>
          {count > 0 && <span class="nav-count" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
        </a>
      })}
    </nav>
    <div class="app-header-links">
      <a class="icon-button" href="#/settings/ai" aria-label={t.aiConnection} title={t.aiConnection}><AudioLines size={17} aria-hidden="true" /></a>
      <a class="icon-button" href={tcHomeUrl} aria-label="TC Home" title="TC Home"><House size={17} aria-hidden="true" /></a>
      <button type="button" class="icon-button" onClick={toggleTheme} aria-label={themeAction} title={themeAction}>
        {dark ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
      </button>
    </div>
  </header>
}
