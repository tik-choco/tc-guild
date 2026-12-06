// Per-DID AI grants between two local mistl daemons: consumer → provider → mock model.
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { retry, randomRoom, secret, startDaemon, startProvider } from './lib/mistl.mjs'
import { model, reply, startMockLlm } from './lib/mock-llm.mjs'

let llm, provider, consumer, chatUrl, grantUrl, token

async function chat() {
  const before = llm.count
  const response = await fetch(chatUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(40_000),
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }),
  })
  return { status: response.status, text: await response.text(), reached: llm.count - before }
}

async function expectAllowed() {
  const result = await chat()
  expect(result).toMatchObject({ status: 200, reached: 1 })
  expect(result.text).toContain(reply)
}

async function expectRefused() {
  expect(await chat()).toMatchObject({ status: 502, reached: 0 })
}

async function setGrant(method, body) {
  const response = await fetch(grantUrl, {
    method, signal: AbortSignal.timeout(10_000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  expect(response.ok, `${method} grant: HTTP ${response.status} ${await response.text()}`).toBe(true)
}

beforeAll(async () => {
  llm = await startMockLlm()
  const room = randomRoom()
  provider = await startProvider(room, llm.baseUrl)
  consumer = await startDaemon('B')
  await consumer.run('config', 'set', 'ai.providers', JSON.stringify([
    { id: 'room', label: 'room', base_url: 'mist-network://' + room, api_key: '', enabled: true },
  ]))
  const served = await consumer.run('ai', 'serve', 'start')
  const api = served.match(/openai_base_url\W+(http:\/\/127\.0\.0\.1:\d+)/)?.[1]
  if (!api) throw new Error('`mistl ai serve start` did not report openai_base_url')
  chatUrl = `${api}/v1/rooms/${room}/chat/completions`

  token = secret((await provider.run('authz', 'token', 'create', 'e2e', '--scope', 'manage', '--json')).replace(/["\s]/g, ''))
  const service = (await provider.run('daemon', 'status')).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  const did = (await consumer.run('key', 'did')).match(/did:key:[A-Za-z0-9]+/)?.[0]
  if (!service || !did) throw new Error('Could not read the provider service URL or the consumer DID')
  grantUrl = `${service}/service/v1/grants/ai/${encodeURIComponent(did)}`
})

afterAll(async () => {
  await consumer?.stop()
  await provider?.stop()
  await llm?.close()
})

// The cases run in order and share the two daemons.
describe('per-DID AI grants', () => {
  it('serves any peer in the initial open mode', async () => {
    // The first requests can fail while the two daemons are still finding each other.
    await retry(expectAllowed)
  })

  it('refuses a DID without a grant in allowlist mode', async () => {
    await provider.run('authz', 'mode', 'ai', 'allowlist')
    await expectRefused()
  })

  it('serves a granted DID without reconnecting', async () => {
    await setGrant('PUT', {})
    await expectAllowed()
  })

  it.each(['day', 'total'])('stops at the request limit per %s', async period => {
    await setGrant('PUT', { limits: { period, max_requests: 1 } })
    await expectAllowed()
    await expectRefused()
  })

  it('refuses after the grant expires', async () => {
    const expires = Date.now() + 15_000
    await setGrant('PUT', { expires_at: new Date(expires).toISOString() })
    await expectAllowed()
    await sleep(Math.max(0, expires - Date.now()) + 2_000)
    await expectRefused()
  })

  it('refuses right after the grant is revoked', async () => {
    await setGrant('PUT', {})
    await expectAllowed()
    await setGrant('DELETE')
    await expectRefused()
  })
})
