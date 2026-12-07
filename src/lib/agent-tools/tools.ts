import type { JsonSchema, ToolDefinition, ToolHandler, ToolRisk } from '@tik-choco/mistlib-mcp/mcp'
import type { JsonObject } from '@tik-choco/mistlib-mcp/wire'
import type { Market } from '../market'
import { matchesOffer, offerLimits } from '../offers'
import type { ListedOffer, OfferInput } from '../offers'
import type { Rental } from '../rentals'

export const namespace = 'tc-guild'
const pageSize = 20
const maxPageSize = 50

type Source = {
  market: Pick<Market, 'snapshot' | 'save' | 'decide'>
  did: string
  displayName(did: string): string
  /** True only if the person reviewed exactly the terms and counterparty that are about to be signed. */
  authorize(id: string, choice: 'accept' | 'reject', signal: AbortSignal): boolean
}

function schema(properties: JsonObject, required: string[] = []): JsonSchema {
  return { type: 'object', properties, required, additionalProperties: false }
}

const string = (maxLength: number, minLength = 1) => ({ type: 'string', minLength, maxLength })
const integer = (maximum: number) => ({ type: 'integer', minimum: 1, maximum })
const offerId = string(104)
const agreementId = string(71)
const paging = { limit: { ...integer(maxPageSize), default: pageSize } }
const agreementFilters = {
  ...paging, cursor: agreementId,
  status: { type: 'string', enum: ['pending', 'formed', 'rejected'] },
}
const offerFields = {
  title: string(offerLimits.title),
  description: string(offerLimits.description),
  models: {
    type: 'array', minItems: 1, maxItems: offerLimits.models, uniqueItems: true,
    items: schema({ name: string(offerLimits.name), description: string(offerLimits.modelDescription, 0) }, ['name', 'description']),
  },
  terms: schema({
    durationDays: integer(3650), dailyLimit: integer(1_000_000), notes: string(offerLimits.notes, 0),
  }, ['durationDays', 'dailyLimit', 'notes']),
  tags: { type: 'array', maxItems: offerLimits.tags, uniqueItems: true, items: string(offerLimits.tag) },
  lang: { type: 'string', enum: ['ja', 'en'] },
}

type Tool = { name: string; risk: ToolRisk; definition: ToolDefinition; handler: ToolHandler }

function tool(name: string, title: string, description: string, inputSchema: JsonSchema,
  risk: ToolRisk, run: (args: JsonObject, signal: AbortSignal) => object | Promise<object>): Tool {
  return {
    name, risk,
    definition: {
      title, description, inputSchema,
      annotations: { readOnlyHint: risk === 'read', destructiveHint: risk === 'destructive' },
    },
    async handler(args, { signal }) {
      const { toolResult } = await import('@tik-choco/mistlib-mcp/mcp')
      try {
        signal.throwIfAborted()
        const data = await run(args, signal)
        return toolResult({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data })
      } catch (error) {
        // Keep storage, signing and transport error details inside the browser.
        const text = error instanceof ToolInputError ? error.message
          : error instanceof Error ? marketErrors[error.message] : undefined
        return toolResult({ content: [{ type: 'text', text: text ?? 'The Guild operation could not be completed.' }], isError: true })
      }
    },
  }
}

class ToolInputError extends Error {}

const marketErrors: Record<string, string> = Object.assign(Object.create(null), {
  offerChanged: 'The offer changed. Read its latest revision and try again.',
  offerUnavailable: 'Offer not found.',
  invalidOffer: 'Check the offer fields and use unique model names.',
  notOwner: 'Only the provider can update this offer.',
  missingRoom: 'Set the offer’s Room ID in TC Guild before approving this request.',
  invalidRental: 'This request is no longer pending or cannot be signed by this provider.',
  notReviewed: 'The request changed after it was reviewed, or could not be reviewed. Ask again so the user can review it.',
})

function paginate<T>(items: T[], args: JsonObject, key: (item: T) => string) {
  const cursor = args.cursor as string | undefined
  const limit = (args.limit as number | undefined) ?? pageSize
  const start = cursor === undefined ? 0 : items.findIndex(item => key(item) === cursor) + 1
  if (cursor !== undefined && start === 0) throw new ToolInputError('Invalid or expired cursor.')
  const page = items.slice(start, start + limit)
  return { page, nextCursor: start + page.length < items.length ? key(page[page.length - 1]) : null }
}

function offerSummary(record: ListedOffer, displayName: Source['displayName']) {
  const { title, providerDid, providerName, tags, lang, terms } = record.body
  return {
    recordId: record.recordId, revision: record.rev, updatedAt: record.ts, title, providerDid,
    providerName: displayName(providerDid) || providerName, tags, lang,
    durationDays: terms.durationDays, dailyLimit: terms.dailyLimit,
  }
}

function rentalSummary(rental: Rental, incoming: boolean) {
  const { context, offer, status } = rental
  const { title, terms: { durationDays, dailyLimit } } = offer.body
  return {
    id: context.id, offerId: offer.recordId, title, status, durationDays, dailyLimit,
    otherPartyDid: incoming ? context.consumer : context.provider,
    requestedAt: rental.bundle.proposal.createdAt,
  }
}

function offerInput(value: JsonObject) {
  // The SDK validates the nested input schema. The market also validates the complete offer before signing.
  const { title, description, models, terms, tags, lang } = value as OfferInput
  return {
    title: title.trim(), description: description.trim(), lang,
    models: models.map(model => ({ name: model.name.trim(), description: model.description.trim() })),
    terms: { ...terms, notes: terms.notes.trim() },
    tags: tags.map(tag => tag.trim()),
  }
}

export function guildTools({ market, did, displayName, authorize }: Source) {
  function rentals(args: JsonObject, incoming: boolean) {
    const entries = market.snapshot().rentals.map(entry => entry.rental).filter(rental =>
      (incoming ? rental.context.provider : rental.context.consumerLeaf) === did
      && (!args.status || args.status === rental.status))
    const { page, nextCursor } = paginate(entries, args, rental => rental.context.id)
    return { [incoming ? 'requests' : 'agreements']: page.map(rental => rentalSummary(rental, incoming)), nextCursor }
  }

  function decision(choice: 'accept' | 'reject') {
    return async (args: JsonObject, signal: AbortSignal) => {
      const id = args.id as string
      await market.decide(id, choice, signal, () => authorize(id, choice, signal))
      return { id, status: choice === 'accept' ? 'formed' : 'rejected' }
    }
  }

  return [
    tool('offer.list', 'List offers',
      'List public offers with optional keyword and exact tag filters. Reuse nextCursor with the same filters.',
      schema({ ...paging, cursor: offerId, query: string(200), tag: string(offerLimits.tag) }), 'read', args => {
        const query = (args.query as string | undefined)?.trim().toLowerCase() ?? ''
        const tag = (args.tag as string | undefined)?.trim() ?? ''
        const matches = market.snapshot().offers.filter(({ body }) =>
          matchesOffer(body, query, tag, displayName(body.providerDid) || body.providerName))
        const { page, nextCursor } = paginate(matches, args, record => record.recordId)
        return { offers: page.map(record => offerSummary(record, displayName)), nextCursor }
      }),
    tool('offer.get', 'Get offer', 'Read a published offer’s description, models, terms and revision.',
      schema({ recordId: offerId }, ['recordId']), 'read', args => {
        const record = market.snapshot().offers.find(offer => offer.recordId === args.recordId)
        if (!record) throw new ToolInputError('Offer not found.')
        const { description, models, terms } = record.body
        return { ...offerSummary(record, displayName), description, models, terms }
      }),
    tool('agreement.list', 'List my agreements', 'List agreements that this user requested. Filter by status or use nextCursor.',
      schema(agreementFilters), 'read', args => rentals(args, false)),
    tool('request.list', 'List incoming requests', 'List requests received as a provider. Filter by status or use nextCursor.',
      schema(agreementFilters), 'read', args => rentals(args, true)),
    tool('offer.create', 'Publish offer', 'Publish an offer. To accept requests, set a Room ID in the Guild offer editor.',
      schema(offerFields, Object.keys(offerFields)), 'write', async (args, signal) => {
        const recordId = await market.save(offerInput(args), displayName(did), undefined, undefined, { signal })
        return { recordId }
      }),
    tool('offer.update', 'Update offer',
      'Replace the public fields of your offer using the revision from offer.get. Keeps the existing Room ID.',
      schema({ recordId: offerId, revision: integer(Number.MAX_SAFE_INTEGER), ...offerFields },
        ['recordId', 'revision', ...Object.keys(offerFields)]), 'write', async (args, signal) => {
        const recordId = args.recordId as string
        await market.save(offerInput(args), displayName(did), undefined, recordId, { expectedRevision: args.revision as number, signal })
        return { recordId }
      }),
    tool('request.approve', 'Approve and sign request', 'Sign the agreement and send its configured Room ID to the contracting consumer.',
      schema({ id: agreementId }, ['id']), 'destructive', decision('accept')),
    tool('request.reject', 'Reject request', 'Sign and send a final rejection of a pending request.',
      schema({ id: agreementId }, ['id']), 'destructive', decision('reject')),
  ]
}

export function registerGuildTools(target: { registerTool: (name: string, definition: ToolDefinition, handler: ToolHandler) => unknown },
  tools: Tool[], allowWrites = false) {
  for (const { name, definition, handler, risk } of tools) {
    if (allowWrites || risk === 'read') target.registerTool(name, definition, handler)
  }
}
