import { hybridSuite } from './hybridOffer'
import { fields } from './wire'

export type HybridPeers = { has(did: string): boolean; add(did: string): void }

/**
 * Remembers on this device which DIDs proved support for the hybrid suite. Entries are only ever added: forgetting one
 * would allow its DID to return to P-256 only, and anyone could cause that by filling a limited list.
 */
export function openHybridPeers(storage: Pick<Storage, 'getItem' | 'setItem'>, key: string): HybridPeers {
  // Kept too, so that a full or blocked storage does not allow a downgrade while the page is open.
  const session = new Set<string>()
  // The parsed record. Other tabs write to it as well, so it is only valid for the same text.
  let known: { text: string | null; peers: Set<string> } = { text: null, peers: new Set() }

  /** Undefined when a record exists that this version cannot read. It is left as it is. */
  function read(): Set<string> | undefined {
    try {
      const text = storage.getItem(key)
      if (text === known.text) return known.peers
      if (text === null) return new Set()
      const value: unknown = JSON.parse(text)
      if (!fields(value, 'version', 'suite', 'peers') || value.version !== 1 || value.suite !== hybridSuite
        || !Array.isArray(value.peers)) return
      known = { text, peers: new Set(value.peers) }
      return known.peers
    } catch { /* Unreadable. */ }
  }

  return {
    has: did => session.has(did) || !!read()?.has(did),
    add(did) {
      session.add(did)
      const peers = read()
      if (!peers || peers.has(did)) return
      const next = new Set(peers).add(did)
      const text = JSON.stringify({ version: 1, suite: hybridSuite, peers: [...next] })
      // A failed write leaves the earlier entries in place. The next proof from this DID tries again.
      try { storage.setItem(key, text) }
      catch {
        console.warn('TC Guild: could not store that a peer supports ' + hybridSuite)
        return
      }
      known = { text, peers: next }
    },
  }
}
