import { object } from './wire'

/** Where the provider's agent listens. The token is the agent's bridge token, not the mistl manage token. */
export type AgentLinkConfig = { url: string; token: string }

/** `permanent` marks an answer that retrying cannot change, such as evidence the agent refuses. */
export class AgentLinkError extends Error {
  constructor(readonly permanent: boolean) { super('agentLink') }
}

const loopback = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** The bridge token is only ever sent to a loopback address. */
export function readAgentLinkConfig(value: unknown): AgentLinkConfig | undefined {
  if (!object(value) || typeof value.url !== 'string' || typeof value.token !== 'string' || value.token.length < 16) return
  try {
    const url = new URL(value.url)
    if (url.protocol !== 'http:' || !loopback.has(url.hostname) || url.username || url.password) return
    return { url: url.origin, token: value.token }
  } catch { /* Not a URL. */ }
}

export function createAgentLink(config: AgentLinkConfig, send: typeof fetch = globalThis.fetch.bind(globalThis)) {
  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    let response: Response
    try {
      response = await send(config.url + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { authorization: 'Bearer ' + config.token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch { throw new AgentLinkError(false) }
    if (!response.ok) throw new AgentLinkError(response.status >= 400 && response.status < 500 && response.status !== 401)
    try { return await response.json() }
    catch { throw new AgentLinkError(false) }
  }
  return {
    submit: (evidence: object) => call('POST', '/v1/contracts', evidence),
    cancel: (id: string) => call('POST', '/v1/contracts/' + encodeURIComponent(id) + '/cancel'),
    async summaries(): Promise<unknown[]> {
      const body = await call('GET', '/v1/summaries')
      if (!object(body) || !Array.isArray(body.summaries)) throw new AgentLinkError(false)
      return body.summaries
    },
  }
}
