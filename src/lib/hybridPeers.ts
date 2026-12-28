import { hybridSuite, hybridVersion } from './hybridOffer'
import { fields } from './wire'

export type HybridPeers = { has(did: string): boolean; add(did: string): void }

/**
 * Remembers on this device which DIDs proved support for the hybrid suite. Forgetting one would allow its DID to return
 * to P-256 only, so entries are never removed. Each DID has a key of its own: tabs can add at the same time, because
 * no tab writes back what it read before.
 */
export function openHybridPeers(storage: Pick<Storage, 'getItem' | 'setItem'>, prefix: string): HybridPeers {
  const entryKey = (did: string) => prefix + 'hybrid-peer:' + did
  // Kept too, so that a full or blocked storage does not allow a downgrade while the page is open.
  const session = new Set<string>()
  let list: { text: string | null; peers: Set<unknown> } = { text: null, peers: new Set() }

  /** An earlier version kept all DIDs in one list. It is still read, but never written. */
  function listed(did: string) {
    const text = storage.getItem(prefix + 'hybrid-peers')
    if (text !== list.text) {
      list = { text, peers: new Set() }
      try {
        const value: unknown = JSON.parse(text ?? '')
        if (fields(value, 'version', 'suite', 'peers') && value.version === 1 && value.suite === hybridSuite
          && Array.isArray(value.peers)) list.peers = new Set(value.peers)
      } catch { /* Unreadable. */ }
    }
    return list.peers.has(did)
  }

  function stored(did: string) {
    // Any value counts, because only a peer with hybrid support gets an entry.
    try { return storage.getItem(entryKey(did)) !== null || listed(did) }
    catch { return false }
  }

  return {
    has: did => session.has(did) || stored(did),
    add(did) {
      session.add(did)
      if (stored(did)) return
      // After a failed write, the next proof from this DID tries again.
      try { storage.setItem(entryKey(did), JSON.stringify({ version: hybridVersion, suite: hybridSuite })) }
      catch { console.warn('TC Guild: could not store that a peer supports ' + hybridSuite) }
    },
  }
}
