import { useEffect, useState } from 'preact/hooks'
import { uuid, validDid } from '../lib/wire'

export const pages = ['browse', 'mine', 'inbox', 'agreements', 'profile', 'settings'] as const
export type Page = typeof pages[number]
export type SettingsTab = 'general' | 'ai' | 'mcp' | 'agent'

export type Route = { page: Exclude<Page, 'settings'> | 'new' | 'sample' | 'missing' }
  | { page: 'settings'; tab: SettingsTab }
  | { page: 'offer' | 'edit'; key: string }

export function readRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, '')
  if (!path) return { page: 'browse' }
  if (path === 'settings') return { page: 'settings', tab: 'general' }
  if (path === 'settings/ai' || path === 'settings/mcp' || path === 'settings/agent') return { page: 'settings', tab: path.slice('settings/'.length) as SettingsTab }
  for (const page of pages) if (page !== 'settings' && path === page) return { page }
  if (path === 'new' || path === 'sample') return { page: path }
  const [page, did, id, extra] = path.split('/')
  if ((page === 'offer' || page === 'edit') && validDid(did) && uuid(id) && extra === undefined) return { page, key: did + '/' + id }
  return { page: 'missing' }
}

/**
 * The offer form that settings was opened from, kept while moving between settings tabs. Settings offers a way back
 * only in that case.
 */
export function formOrigin(previous: string | undefined, route: Route, hash: string) {
  if (route.page === 'new' || route.page === 'edit') return hash
  return route.page === 'settings' ? previous : undefined
}

export function useHashRoute() {
  const [state, setState] = useState(() => {
    const route = readRoute(location.hash)
    return { route, origin: formOrigin(undefined, route, location.hash) }
  })
  useEffect(() => {
    function changed() {
      const route = readRoute(location.hash)
      setState(current => ({ route, origin: formOrigin(current.origin, route, location.hash) }))
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [])
  const { route, origin } = state
  return { route, returnTo: route.page === 'settings' ? origin : undefined }
}
