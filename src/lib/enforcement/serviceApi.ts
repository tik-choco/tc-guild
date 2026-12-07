import { object } from '../wire'

export type GrantBody = { expires_at: string; limits: { period: 'day'; max_requests: number } }

export type ServiceApi = {
  /** PUT replaces the whole grant, so the body always carries the contract's own end time and limit. */
  putGrant(did: string, body: GrantBody): Promise<void>
  /** Removing a grant that is already gone is not an error. */
  deleteGrant(did: string): Promise<void>
  providerNode(): Promise<string>
  usageEvents(after: number): Promise<unknown>
}

/** Failures carry the status only. The URL and the manage token never appear in an error. */
export class ServiceError extends Error {
  constructor(readonly action: string, readonly status?: number) {
    super('service ' + action + (status ? ' ' + status : ''))
  }
}

export function createServiceApi({ baseUrl, token, fetch: send = globalThis.fetch }:
  { baseUrl: string; token: string; fetch?: typeof fetch }): ServiceApi {
  const base = baseUrl.replace(/\/+$/, '')
  const root = base.endsWith('/service/v1') ? base : base + '/service/v1'

  async function call(action: string, method: string, path: string, body?: unknown) {
    let response: Response
    try {
      response = await send(root + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch { throw new ServiceError(action) }
    return { response, action }
  }

  async function read(action: string, path: string): Promise<unknown> {
    const { response } = await call(action, 'GET', path)
    if (!response.ok) throw new ServiceError(action, response.status)
    try { return await response.json() }
    catch { throw new ServiceError(action) }
  }

  return {
    async putGrant(did, body) {
      const { response, action } = await call('putGrant', 'PUT', '/grants/ai/' + encodeURIComponent(did), body)
      if (!response.ok) throw new ServiceError(action, response.status)
    },
    async deleteGrant(did) {
      const { response, action } = await call('deleteGrant', 'DELETE', '/grants/ai/' + encodeURIComponent(did))
      if (!response.ok && response.status !== 404) throw new ServiceError(action, response.status)
    },
    async providerNode() {
      const info = await read('info', '/info')
      if (!object(info) || typeof info.node_id !== 'string' || !/^[0-9a-f]{16}$/.test(info.node_id)) throw new ServiceError('info')
      return info.node_id
    },
    usageEvents: after => read('usageEvents', '/usage/events?after=' + after + '&limit=500'),
  }
}
