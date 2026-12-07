import { describe, expect, it } from 'vitest'
import { readConfig } from './config'

const base = {
  GUILD_AGENT_SERVICE_URL: 'http://127.0.0.1:7777',
  GUILD_AGENT_MANAGE_TOKEN: 'manage-secret',
  GUILD_AGENT_BRIDGE_TOKEN: 'bridge-token-0123456789',
  GUILD_AGENT_PROVIDER_DID: 'did:key:zProvider',
  GUILD_AGENT_STATE: '/tmp/agent-state.json',
}
const noFiles = () => { throw new Error('unexpected file read') }

describe('agent configuration', () => {
  it('reads settings from the environment and applies defaults', () => {
    expect(readConfig(base, noFiles)).toMatchObject({
      serviceUrl: 'http://127.0.0.1:7777', manageToken: 'manage-secret', port: 18787, intervalMs: 15_000, origin: undefined,
    })
  })

  it('reads secrets from files named by *_FILE', () => {
    const rest: Record<string, string | undefined> = { ...base }
    delete rest.GUILD_AGENT_MANAGE_TOKEN
    const config = readConfig({ ...rest, GUILD_AGENT_MANAGE_TOKEN_FILE: '/run/secrets/manage' }, path => {
      expect(path).toBe('/run/secrets/manage')
      return 'file-token\n'
    })
    expect(config.manageToken).toBe('file-token')
  })

  it('refuses to send the manage token to a non-loopback Service API unless told to', () => {
    const remote = { ...base, GUILD_AGENT_SERVICE_URL: 'http://192.0.2.10:7777' }
    expect(() => readConfig(remote, noFiles)).toThrow('loopback')
    expect(readConfig({ ...remote, GUILD_AGENT_ALLOW_REMOTE: '1' }, noFiles).serviceUrl).toBe(remote.GUILD_AGENT_SERVICE_URL)
    expect(() => readConfig({ ...base, GUILD_AGENT_SERVICE_URL: 'ftp://127.0.0.1' }, noFiles)).toThrow('http')
  })

  it('requires every secret and a bridge token of a sensible length', () => {
    expect(() => readConfig({ ...base, GUILD_AGENT_MANAGE_TOKEN: '' }, noFiles)).toThrow('GUILD_AGENT_MANAGE_TOKEN')
    expect(() => readConfig({ ...base, GUILD_AGENT_BRIDGE_TOKEN: 'short' }, noFiles)).toThrow('bridge token')
    expect(() => readConfig({ ...base, GUILD_AGENT_PROVIDER_DID: undefined }, noFiles)).toThrow('GUILD_AGENT_PROVIDER_DID')
    expect(() => readConfig({ ...base, GUILD_AGENT_ORIGIN: 'https://example.com/path' }, noFiles)).toThrow('origin')
  })
})
