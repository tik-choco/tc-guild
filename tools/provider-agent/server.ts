import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { AgentError } from '../../src/lib/enforcement/agent'
import type { Agent } from '../../src/lib/enforcement/agent'

const maxBody = 256 * 1024
const digest = (value: string) => createHash('sha256').update(value).digest()

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > maxBody) throw new AgentError('invalidEvidence')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

/**
 * The only door between the Guild tab and the agent, bound to loopback. It takes signed evidence and cancellations
 * in, and hands usage summaries out. The manage token and Room IDs never pass through it.
 */
export function createBridge({ agent, token, origin }: { agent: Agent; token: string; origin?: string }) {
  const expected = digest(token)

  function reply(response: ServerResponse, status: number, body: unknown, cors: Record<string, string>) {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors })
    response.end(JSON.stringify(body))
  }

  return createServer((request, response) => {
    void (async () => {
      const cors: Record<string, string> = { vary: 'Origin' }
      if (origin && request.headers.origin === origin) {
        Object.assign(cors, {
          'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type',
          'access-control-allow-methods': 'GET, POST',
        })
      }
      // A page on another site cannot reach the bridge by rebinding its DNS name to this address.
      if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(request.headers.host ?? '')) return reply(response, 403, { error: 'host' }, cors)
      if (request.method === 'OPTIONS') {
        response.writeHead(cors['access-control-allow-origin'] ? 204 : 403, cors)
        return response.end()
      }
      const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
      if (!timingSafeEqual(digest(bearer), expected)) return reply(response, 401, { error: 'unauthorized' }, cors)
      const path = (request.url ?? '').split('?')[0]
      try {
        if (request.method === 'GET' && path === '/v1/summaries') return reply(response, 200, { summaries: agent.summaries() }, cors)
        if (request.method === 'POST' && path === '/v1/contracts') {
          return reply(response, 200, await agent.submit(await readBody(request)), cors)
        }
        const cancel = request.method === 'POST' ? /^\/v1\/contracts\/([^/]+)\/cancel$/.exec(path) : null
        if (cancel) return reply(response, 200, await agent.cancel(decodeURIComponent(cancel[1])), cors)
        return reply(response, 404, { error: 'notFound' }, cors)
      } catch (error) {
        if (error instanceof AgentError) return reply(response, 400, { error: error.code }, cors)
        if (error instanceof SyntaxError) return reply(response, 400, { error: 'invalidEvidence' }, cors)
        return reply(response, 500, { error: 'internal' }, cors)
      }
    })()
  })
}
