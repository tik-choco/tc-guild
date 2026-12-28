import type { VNode } from 'preact'
import { describe, expect, it, vi } from 'vitest'
import { messages } from '../i18n'
import type { NetworkStatus } from '../lib/network'
import { Catalog } from './Offers'

vi.mock('preact/hooks', () => ({
  useState: (initial: unknown) => [initial, () => undefined], useRef: () => ({ current: null }), useEffect: () => undefined,
}))

/** Renders function components in place and collects the visible text and the link targets. */
function read(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(read)
  if (typeof node === 'string') return [node]
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const { type, props } = node as VNode<Record<string, unknown>>
  // Fragments and the app's own components are plain functions. Icons are skipped.
  if (typeof type === 'function') return 'size' in props ? [] : read((type as (props: unknown) => unknown)(props))
  return [...(typeof props.href === 'string' ? [props.href] : []), ...read(props.children)]
}

const show = (network: NetworkStatus, lang: 'ja' | 'en', own = false) =>
  read(Catalog({ offers: [], own, network, profiles: { find: () => undefined, rootFor: () => undefined }, t: messages[lang] }))

describe.each(['ja', 'en'] as const)('empty catalog (%s)', lang => {
  const t = messages[lang]
  const titles = [t.connectingCatalog, t.offlineCatalog, t.noPeersTitle, t.noOffersTitle]

  it.each([
    [{ state: 'joining', peers: 0 }, [t.connectingCatalog]],
    [{ state: 'offline', peers: 0 }, [t.offlineCatalog]],
    [{ state: 'joined', peers: 0 }, [t.noPeersTitle, t.noPeersBody, t.recheckOffers]],
    [{ state: 'joined', peers: 2 }, [t.noOffersTitle, t.noOffersBody, t.recheckOffers]],
  ] as [NetworkStatus, string[]][])('explains %o and keeps the sample offer', (network, expected) => {
    const seen = show(network, lang)
    expect(seen).toEqual(expect.arrayContaining([...expected, t.sample, '#/sample']))
    expect(seen.filter(text => titles.includes(text))).toEqual([expected[0]])
    expect(seen.includes(t.recheckOffers)).toBe(network.state === 'joined')
  })

  it('does not depend on peers for the user’s own offers', () => {
    const seen = show({ state: 'joined', peers: 0 }, lang, true)
    expect(seen).toContain(t.noMine)
    expect(seen).not.toContain(t.noPeersTitle)
  })
})
