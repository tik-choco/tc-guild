import { hybridSuite } from './hybridOffer'
import { fields, validDid } from './wire'

export type HybridPeers = { has(did: string): boolean; add(did: string): void }

/** Anyone in the public room can become an entry, so the least recently confirmed ones make way at this size. */
export const hybridPeerLimit = 4096

/** Remembers on this device which DIDs proved support for the hybrid suite. Other tabs' entries are read each time. */
export function openHybridPeers(storage: Pick<Storage, 'getItem' | 'setItem'>, key: string): HybridPeers {
  // Kept too, so that a full or blocked storage does not allow a downgrade while the page is open.
  const session = new Set<string>()

  /** Undefined when a record exists that this version cannot read. It is left as it is. */
  function read(): string[] | undefined {
    try {
      const text = storage.getItem(key)
      if (text === null) return []
      const value: unknown = JSON.parse(text)
      if (fields(value, 'version', 'suite', 'peers') && value.version === 1 && value.suite === hybridSuite
        && Array.isArray(value.peers)) return value.peers.filter(validDid)
    } catch { /* Unreadable. */ }
  }

  return {
    has: did => session.has(did) || !!read()?.includes(did),
    add(did) {
      session.add(did)
      const peers = read()
      // Recent entries stay where they are, which avoids a write for each connection.
      if (!peers || peers.lastIndexOf(did) >= Math.max(0, peers.length - hybridPeerLimit / 2)) return
      const next = [...peers.filter(peer => peer !== did), did].slice(-hybridPeerLimit)
      try { storage.setItem(key, JSON.stringify({ version: 1, suite: hybridSuite, peers: next })) }
      catch { console.warn('TC Guild: could not store that a peer supports ' + hybridSuite) }
    },
  }
}
