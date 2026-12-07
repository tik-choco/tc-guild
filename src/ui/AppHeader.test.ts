import type { VNode } from 'preact'
import { describe, expect, it, vi } from 'vitest'
import { messages } from '../i18n'
import { AppHeader } from './AppHeader'

vi.mock('preact/hooks', () => ({ useRef: () => ({ current: null }), useLayoutEffect: () => undefined }))

function links(node: unknown): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap(links)
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const { type, props } = node as VNode<Record<string, unknown>>
  return [...(type === 'a' ? [props] : []), ...links(props.children)]
}

describe('app header', () => {
  it('links TC Home to its published page in the same tab', () => {
    const header = AppHeader({ badges: { inbox: 0, agreements: 0 }, dark: false, t: messages.ja, toggleTheme() {} })
    const home = links(header).find(props => props['aria-label'] === 'TC Home')
    expect(home?.href).toBe('https://tik-choco.github.io/tc-home/')
    expect(home?.title).toBe('TC Home')
    expect(home?.target).toBeUndefined()
  })
})
