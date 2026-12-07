import { homedir } from 'node:os'
import { join } from 'node:path'

export type AgentConfig = {
  serviceUrl: string
  manageToken: string
  providerDid: string
  bridgeToken: string
  /** The Guild origin allowed to call the bridge from the browser. Without it only non-browser clients can. */
  origin?: string
  port: number
  statePath: string
  intervalMs: number
}

type Env = Record<string, string | undefined>

const loopback = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * Secrets come from the environment or from files named by `*_FILE`; none is read from the repository.
 * The manage token only goes to a loopback Service API unless GUILD_AGENT_ALLOW_REMOTE=1 says otherwise.
 */
export function readConfig(env: Env, readFile: (path: string) => string): AgentConfig {
  const need = (name: string) => {
    const value = env[name]?.trim()
    if (!value) throw new Error(name + ' is required')
    return value
  }
  const secret = (name: string) => {
    const file = env[name + '_FILE']?.trim()
    return file ? readFile(file).trim() : need(name)
  }
  const serviceUrl = need('GUILD_AGENT_SERVICE_URL')
  let service: URL
  try { service = new URL(serviceUrl) }
  catch { throw new Error('GUILD_AGENT_SERVICE_URL is not a URL') }
  if (!['http:', 'https:'].includes(service.protocol)) throw new Error('GUILD_AGENT_SERVICE_URL must be http or https')
  if (!loopback.has(service.hostname) && env.GUILD_AGENT_ALLOW_REMOTE !== '1') {
    throw new Error('GUILD_AGENT_SERVICE_URL is not a loopback address; set GUILD_AGENT_ALLOW_REMOTE=1 to send the manage token there')
  }
  const manageToken = secret('GUILD_AGENT_MANAGE_TOKEN')
  const bridgeToken = secret('GUILD_AGENT_BRIDGE_TOKEN')
  if (!manageToken || bridgeToken.length < 16) throw new Error('The manage token is empty or the bridge token is shorter than 16 characters')
  const origin = env.GUILD_AGENT_ORIGIN?.trim()
  if (origin && new URL(origin).origin !== origin) throw new Error('GUILD_AGENT_ORIGIN must be an origin such as https://example.com')
  const port = Number(env.GUILD_AGENT_PORT ?? 18787)
  const interval = Number(env.GUILD_AGENT_INTERVAL_SEC ?? 15)
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !(interval >= 1)) throw new Error('GUILD_AGENT_PORT or GUILD_AGENT_INTERVAL_SEC is invalid')
  const state = env.GUILD_AGENT_STATE?.trim()
    || join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'tc-guild', 'provider-agent.json')
  return {
    serviceUrl, manageToken, providerDid: need('GUILD_AGENT_PROVIDER_DID'), bridgeToken, origin: origin || undefined,
    port, statePath: state, intervalMs: interval * 1000,
  }
}
