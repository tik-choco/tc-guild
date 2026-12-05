import { useEffect, useState } from 'preact/hooks'
import { uuid, validDid } from '../lib/wire'

export const pages = ['browse', 'mine', 'inbox', 'agreements', 'profile', 'settings'] as const
export type Page = typeof pages[number]
export type SettingsTab = 'general' | 'ai' | 'mcp'

type Route = { page: Exclude<Page, 'settings'> | 'new' | 'sample' | 'missing' }
  | { page: 'settings'; tab: SettingsTab }
  | { page: 'offer' | 'edit'; key: string }

function readRoute(): Route {
  const path = location.hash.replace(/^#\/?/, '')
  if (!path) return { page: 'browse' }
  if (path === 'settings') return { page: 'settings', tab: 'general' }
  if (path === 'settings/ai' || path === 'settings/mcp') return { page: 'settings', tab: path === 'settings/ai' ? 'ai' : 'mcp' }
  for (const page of pages) if (page !== 'settings' && path === page) return { page }
  if (path === 'new' || path === 'sample') return { page: path }
  const [page, did, id, extra] = path.split('/')
  if ((page === 'offer' || page === 'edit') && validDid(did) && uuid(id) && extra === undefined) return { page, key: did + '/' + id }
  return { page: 'missing' }
}

export function useHashRoute() {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    function changed() {
      setRoute(readRoute())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [])
  return route
}
