import { useEffect, useState } from 'preact/hooks'
import { uuid, validDid } from '../lib/wire'

export const pages = ['browse', 'mine', 'inbox', 'agreements', 'settings', 'profile'] as const

type Route = { page: typeof pages[number] | 'new' | 'missing' } | { page: 'offer' | 'edit'; key: string }

function readRoute(): Route {
  const path = location.hash.replace(/^#\/?/, '')
  if (!path) return { page: 'browse' }
  for (const page of pages) if (path === page) return { page }
  if (path === 'new') return { page: 'new' }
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
