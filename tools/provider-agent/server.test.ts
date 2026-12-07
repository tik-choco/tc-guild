import { afterEach, beforeAll, expect, it } from 'vitest'
import { request } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { openAgent } from '../../src/lib/enforcement/agent'
import type { Agent } from '../../src/lib/enforcement/agent'
import type { GrantBody } from '../../src/lib/enforcement/serviceApi'
import { listed, writeOffer } from '../../src/lib/offers'
import { decideRental, makeRental } from '../../src/lib/rentals'
import type { Rental } from '../../src/lib/rentals'
import { makeSigner, pairedSigner } from '../../src/lib/testkit'
import { createBridge } from './server'

const token = 'bridge-token-0123456789'
const origin = 'https://guild.example'
let provider: Awaited<ReturnType<typeof makeSigner>>
let formed: Rental
const servers: Server[] = []

beforeAll(async () => {
  provider = await makeSigner()
  const paired = await pairedSigner()
  const record = await writeOffer(provider, {
    title: 'Bridge QA', description: 'bridge', models: [{ name: 'm', description: '' }],
    terms: { durationDays: 2, dailyLimit: 5, notes: '' }, tags: [], lang: 'en',
  }, 'Provider')
  if (!listed(record)) throw new Error('Expected a live offer')
  formed = await decideRental(await makeRental(record, paired.leaf, paired.delegation), 'accept', provider)
})

afterEach(() => { for (const server of servers.splice(0)) server.close() })

async function listen(agent: Agent) {
  const server = createBridge({ agent, token, origin })
  servers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}

it('takes signed evidence and cancellations from the Guild tab and returns usage summaries', async ctx => {
  const grants: { did: string; body: GrantBody }[] = []
  const removed: string[] = []
  const agent = await openAgent({
    providerDid: provider.did,
    store: { load: () => undefined, save() {} },
    service: {
      async putGrant(did, body) { grants.push({ did, body }) },
      async deleteGrant(did) { removed.push(did) },
      async providerNode() { return '0123456789abcdef' },
      async usageEvents(after) { return { events: [], next: after, oldest: null, gap: false } },
    },
  })
  let base: string
  try { base = await listen(agent) }
  catch (error) {
    // Some sandboxes do not allow even a loopback socket. That is a skipped check, not a passed one.
    if ((error as NodeJS.ErrnoException).code === 'EPERM' || (error as NodeJS.ErrnoException).code === 'EACCES') ctx.skip()
    throw error
  }
  // node:http, because fetch does not let a script set the Origin header.
  const call = (path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {},
    auth: string | null = 'Bearer ' + token) => new Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>(
    (resolve, reject) => {
      const headers = { ...(auth ? { authorization: auth } : {}), 'content-type': 'application/json', ...init.headers }
      const outgoing = request(base + path, { method: init.method ?? 'GET', headers }, response => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { text += chunk })
        response.on('end', () => resolve({
          status: response.statusCode ?? 0,
          headers: { get: name => { const value = response.headers[name.toLowerCase()]; return typeof value === 'string' ? value : null } },
          json: async () => JSON.parse(text) as unknown,
        }))
      })
      outgoing.on('error', reject)
      outgoing.end(init.body)
    })

  expect((await call('/v1/summaries', {}, null)).status).toBe(401)
  expect((await call('/v1/summaries', {}, 'Bearer wrong-token-0123456789')).status).toBe(401)
  expect((await call('/v1/nothing')).status).toBe(404)

  const post = await call('/v1/contracts', { method: 'POST', body: JSON.stringify({ context: formed.context, bundle: formed.bundle }) })
  expect(post.status).toBe(200)
  expect(await post.json()).toMatchObject({ id: formed.context.id, state: 'active' })
  expect(grants).toHaveLength(1)
  expect(grants[0].body.limits).toEqual({ period: 'day', max_requests: 5 })

  const tampered = structuredClone(formed.bundle)
  tampered.proposal.subjects[0].inlineBase64 = btoa('tampered')
  const refused = await call('/v1/contracts', { method: 'POST', body: JSON.stringify({ context: formed.context, bundle: tampered }) })
  expect(refused.status).toBe(400)
  expect(await refused.json()).toEqual({ error: 'invalidEvidence' })
  expect((await call('/v1/contracts', { method: 'POST', body: '{' })).status).toBe(400)

  const summaries = await (await call('/v1/summaries')).json() as { summaries: { id: string; enforced: boolean }[] }
  expect(summaries.summaries).toMatchObject([{ id: formed.context.id, enforced: true }])
  // The summaries carry counts only: no token, Room ID or evidence.
  expect(JSON.stringify(summaries)).not.toContain(token)
  expect(JSON.stringify(summaries)).not.toContain('bundle')

  const cancelled = await call('/v1/contracts/' + encodeURIComponent(formed.context.id) + '/cancel', { method: 'POST' })
  expect(await cancelled.json()).toMatchObject({ state: 'cancelled' })
  expect(removed).toEqual([formed.context.consumer])

  const allowed = await call('/v1/summaries', { headers: { origin } })
  expect(allowed.headers.get('access-control-allow-origin')).toBe(origin)
  const other = await call('/v1/summaries', { headers: { origin: 'https://evil.example' } })
  expect(other.headers.get('access-control-allow-origin')).toBeNull()
  const preflight = await call('/v1/contracts', { method: 'OPTIONS', headers: { origin } }, null)
  expect(preflight.status).toBe(204)
  expect((await call('/v1/contracts', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }, null)).status).toBe(403)
})
