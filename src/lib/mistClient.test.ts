import { mistSignalingConfig } from '@tik-choco/mistseed/signaling'
import { expect, it, vi } from 'vitest'
import { appName, configureGuildNode } from './mistClient'

const configureNode = vi.hoisted(() => vi.fn())
vi.mock('@tik-choco/mistseed/node', () => ({ configureNode }))

it('keeps the shared nostr_auto signaling so that local relays are tried first', () => {
  configureGuildNode()
  // An exact match: a node config here would replace the shared signaling settings.
  expect(configureNode).toHaveBeenCalledExactlyOnceWith({ app: appName })
  expect(mistSignalingConfig().signaling.mode).toBe('nostr_auto')
})
