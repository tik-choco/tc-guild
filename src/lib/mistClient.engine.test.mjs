import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import init from '@tik-choco/mistlib'
import { ensureNode, setNetworkEnabled } from '@tik-choco/mistseed/node'
import { afterEach, expect, it, vi } from 'vitest'
import { configureGuildNode } from './mistClient'

const resolve = createRequire(import.meta.url).resolve

afterEach(() => vi.unstubAllGlobals())

it('initializes the bundled engine with the shared nostr_auto configuration offline', async () => {
  const wasm = await readFile(resolve('@tik-choco/mistlib/mistlib_wasm_bg.wasm'))
  const fetch = vi.fn(() => { throw new Error('Unexpected network request during node initialization') })
  vi.stubGlobal('fetch', fetch)
  await init({ module_or_path: wasm })

  configureGuildNode()
  try {
    const node = await ensureNode()
    expect(node.initialized).toBe(true)
    expect(node.config.signaling.mode).toBe('nostr_auto')
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    setNetworkEnabled(false)
  }
})
