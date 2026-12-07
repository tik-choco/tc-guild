import { DEFINITION_DIGEST_META, definitionDigest, McpServer, toolRisk } from '@tik-choco/mistlib-mcp/mcp'
import type { ConfirmRequest, ToolDefinition } from '@tik-choco/mistlib-mcp/mcp'
import { canonicalBytes, MCP_VERSION } from '@tik-choco/mistlib-mcp/wire'
import type { JsonObject } from '@tik-choco/mistlib-mcp/wire'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { Market } from '../market'
import { listed, writeOffer } from '../offers'
import type { ListedOffer, OfferInput } from '../offers'
import { decideRental, makeRental } from '../rentals'
import type { Rental } from '../rentals'
import { makeSigner, pairedSigner } from '../testkit'
import { guildTools, namespace, registerGuildTools } from './tools'

const input: OfferInput = {
  title: 'Summarizer', description: 'Summarize and draft in Japanese',
  models: [{ name: 'QA model', description: 'Text only' }],
  terms: { durationDays: 7, dailyLimit: 20, notes: 'One week' }, tags: ['chat'], lang: 'en',
}
const privateRoom = 'test-contract-private-room'
let did: string
let offer: ListedOffer
let ownOffer: ListedOffer
let agreement: Rental
let incoming: Rental
let unrelated: Rental

beforeAll(async () => {
  const [{ leaf: current, delegation: currentPairing }, provider, { leaf: anotherConsumer, delegation: anotherPairing }] =
    await Promise.all([pairedSigner(), makeSigner(), pairedSigner()])
  did = current.did
  const otherRecord = await writeOffer(provider, input, 'Public provider')
  const ownRecord = await writeOffer(current, { ...input, title: 'Vision', tags: ['image'] }, 'My profile')
  if (!listed(otherRecord) || !listed(ownRecord)) throw new Error('Expected published offers')
  offer = otherRecord
  ownOffer = ownRecord
  agreement = await decideRental(await makeRental(offer, current, currentPairing), 'accept', provider)
  incoming = await makeRental(ownOffer, anotherConsumer, anotherPairing)
  unrelated = await makeRental(offer, anotherConsumer, anotherPairing)
})

const servers: McpServer[] = []
afterEach(() => servers.splice(0).forEach(server => server.dispose()))

async function setup(allowWrites?: boolean, confirm = vi.fn<(request: ConfirmRequest) => boolean>(() => false),
  authorize = vi.fn<(id: string, choice: 'accept' | 'reject', signal: AbortSignal) => boolean>(() => true)) {
  const sign = vi.fn()
  const market = {
    snapshot: (): ReturnType<Market['snapshot']> => ({
      offers: [offer, ownOffer],
      rentals: [
        { rental: agreement, roomId: privateRoom }, { rental: incoming }, { rental: unrelated, roomId: privateRoom },
      ],
      network: { state: 'joined', peers: 0 },
      agent: { state: 'off' },
    }),
    save: vi.fn(async () => ownOffer.recordId),
    decide: vi.fn<Market['decide']>(async (id, choice, _signal, reviewStillMatches) => {
      if (!reviewStillMatches?.()) throw new Error('notReviewed')
      sign(id, choice)
    }),
  }
  const tools = guildTools({ market, did, displayName: id => id === did ? 'Current profile' : '', authorize })
  type Reply = {
    id: number
    result?: { tools?: (ToolDefinition & { name: string })[]; structuredContent?: JsonObject; isError?: boolean }
    error?: { message: string }
  }
  const replies = new Map<number, Reply>()
  const server = new McpServer({
    namespace, confirm,
    transport: {
      onMessage: () => () => {},
      send(bytes) {
        const reply: Reply = JSON.parse(new TextDecoder().decode(bytes))
        if (typeof reply.id === 'number') replies.set(reply.id, reply)
      },
    },
  })
  servers.push(server)
  registerGuildTools(server, tools, allowWrites)

  let nextId = 0
  async function rpc(method: string, params?: JsonObject) {
    const id = ++nextId
    await server.receive(canonicalBytes({ jsonrpc: '2.0', id, method, ...(params && { params }) }))
    await vi.waitFor(() => expect(replies.has(id)).toBe(true))
    return replies.get(id)!
  }
  await rpc('initialize', { protocolVersion: MCP_VERSION, clientInfo: { name: 'test', version: '1' }, capabilities: {} })
  await server.receive(canonicalBytes({ jsonrpc: '2.0', method: 'notifications/initialized' }))
  const call = (name: string, args: JsonObject = {}) => {
    const definition = tools.find(tool => tool.name === name)!.definition
    return rpc('tools/call', { name, arguments: args, _meta: { [DEFINITION_DIGEST_META]: definitionDigest(name, definition) } })
  }
  return { call, rpc, market, confirm, authorize, sign }
}

it('registers only read tools by default and does not execute a direct write call', async () => {
  const { rpc, call, market, confirm } = await setup()
  const result = await rpc('tools/list')
  expect(result.result?.tools?.map(tool => [tool.name, toolRisk(tool.annotations)])).toEqual([
    ['agreement.list', 'read'], ['offer.get', 'read'], ['offer.list', 'read'], ['request.list', 'read'],
  ])
  expect((await call('offer.create', input)).error).toBeDefined()
  expect(market.save).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
})

it('filters and pages offers and returns their public details', async () => {
  const { call } = await setup()
  expect((await call('offer.list', { query: 'QA MODEL', tag: 'chat' })).result?.structuredContent).toMatchObject({
    offers: [{ recordId: offer.recordId, title: input.title }], nextCursor: null,
  })
  const first = await call('offer.list', { limit: 1 })
  expect(first.result?.structuredContent?.nextCursor).toBe(offer.recordId)
  expect((await call('offer.list', { cursor: offer.recordId, limit: 1 })).result?.structuredContent).toMatchObject({
    offers: [{ recordId: ownOffer.recordId, providerName: 'Current profile' }], nextCursor: null,
  })
  expect((await call('offer.get', { recordId: offer.recordId })).result?.structuredContent).toMatchObject({
    description: input.description, models: input.models, terms: input.terms, revision: offer.rev,
  })
})

it('isolates contracting roles and excludes the private room and proof bundle from results', async () => {
  const { call } = await setup()
  const agreements = await call('agreement.list', { status: 'formed' })
  expect(agreements.result?.structuredContent).toMatchObject({
    agreements: [{ id: agreement.context.id, offerId: offer.recordId, status: 'formed' }], nextCursor: null,
  })
  const requests = await call('request.list')
  expect(requests.result?.structuredContent).toMatchObject({
    requests: [{ id: incoming.context.id, offerId: ownOffer.recordId, status: 'pending' }], nextCursor: null,
  })
  for (const reply of [agreements, requests, await call('offer.get', { recordId: ownOffer.recordId })]) {
    expect(JSON.stringify(reply)).not.toMatch(/roomId|test-contract-private-room|inlineBase64|bundle/)
  }
})

it('filters by tag and agreement status and reports an unknown offer', async () => {
  const { call } = await setup()
  expect((await call('offer.list', { tag: 'image' })).result?.structuredContent).toMatchObject({
    offers: [{ recordId: ownOffer.recordId }], nextCursor: null,
  })
  // Only the other offer is titled "Summarizer", and it lacks this tag.
  expect((await call('offer.list', { query: 'summarizer', tag: 'image' })).result?.structuredContent)
    .toEqual({ offers: [], nextCursor: null })
  expect((await call('agreement.list', { status: 'pending' })).result?.structuredContent)
    .toEqual({ agreements: [], nextCursor: null })
  expect((await call('request.list', { status: 'formed' })).result?.structuredContent)
    .toEqual({ requests: [], nextCursor: null })
  expect((await call('offer.get', { recordId: 'missing' })).result).toMatchObject({
    isError: true, content: [{ type: 'text', text: 'Offer not found.' }],
  })
})

it('runs confirmed writes once each without returning the private room', async () => {
  const { call, market, confirm, authorize, sign } = await setup(true, vi.fn<(request: ConfirmRequest) => boolean>(() => true))
  const created = await call('offer.create', input)
  expect(created.result?.structuredContent).toEqual({ recordId: ownOffer.recordId })
  expect(market.save).toHaveBeenCalledExactlyOnceWith(input, 'Current profile', undefined, undefined,
    { signal: expect.any(AbortSignal) })
  const approved = await call('request.approve', { id: incoming.context.id })
  expect(approved.result?.structuredContent).toEqual({ id: incoming.context.id, status: 'formed' })
  expect(sign).toHaveBeenCalledExactlyOnceWith(incoming.context.id, 'accept')
  expect(authorize).toHaveBeenCalledExactlyOnceWith(incoming.context.id, 'accept', confirm.mock.calls[1][0].signal)
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(JSON.stringify([created, approved])).not.toContain(privateRoom)
})

it('does not sign a decision that was not reviewed or changed after review', async () => {
  const { call, confirm, sign, authorize } = await setup(true, vi.fn<(request: ConfirmRequest) => boolean>(() => true),
    vi.fn(() => false))
  for (const name of ['request.approve', 'request.reject']) {
    expect((await call(name, { id: incoming.context.id })).result).toMatchObject({
      isError: true, content: [{ type: 'text', text: expect.stringContaining('Ask again') }],
    })
  }
  expect(authorize.mock.calls).toEqual([
    [incoming.context.id, 'accept', confirm.mock.calls[0][0].signal],
    [incoming.context.id, 'reject', confirm.mock.calls[1][0].signal],
  ])
  expect(sign).not.toHaveBeenCalled()
})

it('requires confirmation each time writes are enabled and rejects a Room ID in input', async () => {
  const { rpc, call, market, confirm } = await setup(true)
  const result = await rpc('tools/list')
  expect(result.result?.tools?.filter(tool => toolRisk(tool.annotations) !== 'read').map(tool => [tool.name, toolRisk(tool.annotations)])).toEqual([
    ['offer.create', 'write'], ['offer.update', 'write'], ['request.approve', 'destructive'], ['request.reject', 'destructive'],
  ])
  expect((await call('offer.create', { ...input, roomId: privateRoom })).error).toBeDefined()
  expect(confirm).not.toHaveBeenCalled()
  expect((await call('request.approve', { id: incoming.context.id })).error?.message).toBe('Confirmation denied')
  expect(market.decide).not.toHaveBeenCalled()
  confirm.mockReturnValueOnce(true)
  expect((await call('offer.update', { ...input, recordId: ownOffer.recordId, revision: ownOffer.rev })).result?.structuredContent)
    .toEqual({ recordId: ownOffer.recordId })
  expect(market.save).toHaveBeenCalledWith(input, 'Current profile', undefined, ownOffer.recordId,
    { expectedRevision: ownOffer.rev, signal: expect.any(AbortSignal) })
  expect((await call('request.reject', { id: incoming.context.id })).error?.message).toBe('Confirmation denied')
  expect(confirm).toHaveBeenCalledTimes(3)
  expect(market.decide).not.toHaveBeenCalled()
})
