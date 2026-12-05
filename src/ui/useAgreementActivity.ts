import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { storagePrefix } from '../crypto/identity'
import type { LocalRental } from '../lib/market'
import { agreementHash, object } from '../lib/wire'
import { agreementActivity, agreementNotices, unreadAgreements } from './agreementState'
import type { AgreementMilestone, AgreementNotice } from './agreementState'

function readSeen(key: string) {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '')
    if (object(value)) return new Map(Object.entries(value).filter((entry): entry is [string, AgreementMilestone] =>
      agreementHash(entry[0]) && (entry[1] === 'formed' || entry[1] === 'roomReceived')))
  } catch { /* A fresh session can still track read state. */ }
  return new Map<string, AgreementMilestone>()
}

export function useAgreementActivity(did: string, entries: LocalRental[] | undefined, viewing: boolean,
  notify: (notice: AgreementNotice) => void) {
  const key = storagePrefix + did + ':agreements-seen'
  const activity = useMemo(() => entries && agreementActivity(entries, did), [did, entries])
  const previous = useRef<typeof activity>()
  const [seen, setSeen] = useState(() => ({ key, records: readSeen(key) }))
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')
  const records = useMemo(() => seen.key === key ? seen.records : readSeen(key), [key, seen])

  useEffect(() => {
    const updateVisibility = () => setVisible(document.visibilityState === 'visible')
    const sync = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === key || event.key === null)) {
        setSeen({ key, records: readSeen(key) })
      }
    }
    document.addEventListener('visibilitychange', updateVisibility)
    window.addEventListener('storage', sync)
    return () => {
      document.removeEventListener('visibilitychange', updateVisibility)
      window.removeEventListener('storage', sync)
    }
  }, [key])

  useEffect(() => {
    if (activity && previous.current) {
      for (const notice of agreementNotices(previous.current, activity)) notify(notice)
    }
    previous.current = activity
  }, [activity, notify])

  const unread = useMemo(() => activity ? unreadAgreements(activity.milestones, records) : [], [activity, records])
  useEffect(() => {
    if (!viewing || !visible || !unread.length) return
    const next = readSeen(key)
    for (const [id, state] of unreadAgreements(records, next)) next.set(id, state)
    for (const [id, state] of unreadAgreements(new Map(unread), next)) next.set(id, state)
    try { localStorage.setItem(key, JSON.stringify(Object.fromEntries(next))) }
    catch { /* The read state is still available in this tab. */ }
    setSeen({ key, records: next })
  }, [key, records, unread, viewing, visible])

  return { inbox: activity?.pending.size ?? 0, agreements: unread.length }
}
