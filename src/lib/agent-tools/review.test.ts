import { canonicalJson } from '@tik-choco/mistseed/envelope'
import { acceptProfileRecord, buildProfileEnvelope } from '@tik-choco/mistseed/profile'
import type { AcceptedProfileRecord } from '@tik-choco/mistseed/profile'
import { isValidElement, toChildArray } from 'preact'
import type { ComponentChildren, VNode } from 'preact'
import { useRef } from 'preact/hooks'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { messages } from '../../i18n'
import { AgreementConfirmation, OfferTerms } from '../../ui/AgreementConfirmation'
import { McpConfirmation } from '../../ui/McpSettings'
import { PartyProfile } from '../../ui/Profile'
import { listed, writeOffer } from '../offers'
import type { ListedOffer, OfferInput } from '../offers'
import { decideRental, makeRental } from '../rentals'
import type { Rental } from '../rentals'
import { makeSigner, pairedSigner } from '../testkit'
import type { PendingApproval } from './provider'
import { createApprovalGate, readReview, reviewMatches, reviewTarget } from './review'

vi.mock('preact/hooks', async importOriginal => ({
  ...await importOriginal<typeof import('preact/hooks')>(),
  useRef: vi.fn(),
}))

const input: OfferInput = {
  title: 'Summarizer', description: 'Summarize', models: [{ name: 'QA model', description: 'Text only' }],
  terms: { durationDays: 7, dailyLimit: 20, notes: 'One week' }, tags: [], lang: 'en',
}
let me: string
let consumer: string
let offer: ListedOffer
let pending: Rental
let formed: Rental
let buyerProfile: AcceptedProfileRecord

beforeAll(async () => {
  const [provider, { leaf: buyer, delegation }] = await Promise.all([makeSigner(), pairedSigner()])
  me = provider.did
  consumer = buyer.did
  const record = await writeOffer(provider, input, 'Provider')
  if (!listed(record)) throw new Error('Expected a published offer')
  offer = record
  pending = await makeRental(offer, buyer, delegation)
  formed = await decideRental(pending, 'accept', provider)
  const recordWithProfile = await buildProfileEnvelope(buyer, { body: { displayName: 'Buyer' }, now: Date.now() })
  const accepted = await acceptProfileRecord(canonicalJson(recordWithProfile))
  if (!accepted.ok) throw new Error('Expected an accepted profile')
  buyerProfile = accepted
})

const profiles = (name = 'Buyer', root?: string) => ({
  find: (did: string) => did === consumer ? { ...buyerProfile, body: { ...buyerProfile.body, displayName: name } } : undefined,
  rootFor: (did: string) => did === consumer ? root : undefined,
})
const read = (entries = [{ rental: pending }], directory = profiles(), room = 'private-room') =>
  readReview(pending.context.id, 'accept', entries, me, directory, () => room)
const withBody = (body: object) => ({ rental: { ...pending, offer: { ...offer, body: { ...offer.body, ...body } } } })

describe('agent signing review', () => {
  it('maps only the signing tools to a decision', () => {
    expect(reviewTarget('request.approve', { id: 'a' })).toEqual({ choice: 'accept', id: 'a' })
    expect(reviewTarget('request.reject', { id: 'a' })).toEqual({ choice: 'reject', id: 'a' })
    expect(reviewTarget('request.reject', {})).toEqual({ choice: 'reject', id: '' })
    expect(reviewTarget('offer.create', { id: 'a' })).toBeUndefined()
    expect(reviewTarget('toString', {})).toBeUndefined()
  })

  it('reads the terms and the counterparty of a pending request', () => {
    // The contract names the paired root DID, while the profile is found by the browser key.
    expect(pending.context.consumer).not.toBe(consumer)
    expect(read()).toMatchObject({
      consumer, roomReady: true,
      offer: { title: 'Summarizer', models: input.models, terms: input.terms },
    })
    expect(read()?.profiles.find(consumer)?.body.displayName).toBe('Buyer')
  })

  it('requires a pending incoming request, readable terms and a counterparty profile', () => {
    const entries = [{ rental: pending }]
    expect(read([])).toBeUndefined()
    expect(read([{ rental: formed }])).toBeUndefined()
    expect(readReview(pending.context.id, 'accept', entries, me, undefined, () => 'private-room')).toBeUndefined()
    expect(readReview(pending.context.id, 'accept', entries, consumer, profiles(), () => 'private-room')).toBeUndefined()
    expect(read(entries, { ...profiles(), find: () => undefined })).toBeUndefined()
    expect(read([withBody({ models: [] })])).toBeUndefined()
    expect(read([withBody({ terms: undefined })])).toBeUndefined()
    expect(read([withBody({ terms: { ...input.terms, durationDays: 0 } })])).toBeUndefined()
    expect(read([withBody({ terms: { ...input.terms, dailyLimit: Number.NaN } })])).toBeUndefined()
    expect(read(undefined, { find: () => { throw new Error('unreadable') }, rootFor: () => undefined })).toBeUndefined()
  })

  it('changes the fingerprint when the terms, the counterparty profile or the Room ID change', () => {
    const base = read()?.fingerprint
    expect(base).toEqual(expect.any(String))
    expect(read()?.fingerprint).toBe(base)
    expect(read(undefined, profiles('Someone else'))?.fingerprint).not.toBe(base)
    expect(read(undefined, profiles('Buyer', 'first-root'))?.fingerprint)
      .not.toBe(read(undefined, profiles('Buyer', 'second-root'))?.fingerprint)
    expect(read(undefined, profiles(), 'another-room')?.fingerprint).not.toBe(base)
    const changed = withBody({ terms: { ...input.terms, dailyLimit: 21 } })
    expect(read([changed])?.fingerprint).not.toBe(base)
  })

  it('only matches the review that was looked at', () => {
    expect(reviewMatches('a', 'a')).toBe(true)
    expect(reviewMatches('a', 'b')).toBe(false)
    expect(reviewMatches('a', undefined)).toBe(false)
    expect(reviewMatches(undefined, undefined)).toBe(false)
  })

  it('lets a granted review be redeemed once and only while unchanged', () => {
    const gate = createApprovalGate()
    const { signal } = new AbortController()
    expect(gate.redeem(signal, 'a')).toBe(false)
    gate.grant(signal, 'a')
    expect(gate.redeem(new AbortController().signal, 'a')).toBe(false)
    expect(gate.redeem(signal, 'a')).toBe(true)
    expect(gate.redeem(signal, 'a')).toBe(false)
    gate.grant(signal, 'a')
    expect(gate.redeem(signal, 'b')).toBe(false)
    expect(gate.redeem(signal, 'a')).toBe(false)
    gate.grant(signal, 'a')
    expect(gate.redeem(signal, undefined)).toBe(false)
  })
})

function children(node: VNode) {
  return (node.props as { children?: ComponentChildren }).children
}

function descendants(view: ComponentChildren): VNode[] {
  return toChildArray(view).flatMap(child => isValidElement(child) ? [child, ...descendants(children(child))] : [])
}

function textContent(view: ComponentChildren): string {
  return toChildArray(view).map(child => isValidElement(child) ? textContent(children(child)) : String(child)).join('')
}

function componentProps<P>(view: ComponentChildren, component: (props: P) => VNode): P {
  const node = descendants(view).find(child => child.type === component)
  expect(node).toBeDefined()
  return node!.props as P
}

function click(button: VNode) {
  const { onClick } = button.props as { children?: ComponentChildren; onClick(): void }
  onClick()
}

function mcpApproval(name = 'request.approve'): PendingApproval {
  return {
    gateway: 'gateway-fingerprint',
    request: {
      name, requestId: 1, signal: new AbortController().signal, arguments: { id: pending.context.id },
      risk: 'destructive', definition: { title: 'Review', inputSchema: { type: 'object' } },
    },
    finish: vi.fn(),
  }
}

function signingButton(view: ComponentChildren) {
  return descendants(view).find(node => node.type === 'button'
    && 'data-testid' in node.props && node.props['data-testid'] === 'confirm-agreement-action')
}

describe('agreement confirmation', () => {
  it('shows the source, signed terms and counterparty for an MCP approval', () => {
    vi.mocked(useRef).mockReturnValue({ current: undefined })
    const approval = mcpApproval()
    const review = read()!
    const dialog = McpConfirmation({ approval, review, lang: 'en' })
    expect(dialog.type).toBe(AgreementConfirmation)
    const props = dialog.props as Parameters<typeof AgreementConfirmation>[0]
    const confirmation = AgreementConfirmation(props)
    expect(textContent(confirmation)).toContain('gateway-fingerprint')

    const terms = OfferTerms(componentProps(confirmation, OfferTerms))
    expect(textContent(terms)).toContain('QA model')
    expect(textContent(terms)).toContain('7 days · 20 requests/day')
    expect(textContent(terms)).toContain('One week')

    const party = PartyProfile(componentProps(confirmation, PartyProfile))
    expect(textContent(party)).toContain('Buyer')
    expect(textContent(party)).toContain(consumer)

    const button = signingButton(confirmation)!
    expect(button.props).toMatchObject({ disabled: false })
    click(button)
    expect(approval.finish).toHaveBeenCalledExactlyOnceWith(true, review.fingerprint)
  })

  it.each(['request.approve', 'request.reject'])('offers only denial for %s while terms are unavailable', name => {
    vi.mocked(useRef).mockReturnValue({ current: undefined })
    const approval = mcpApproval(name)
    const review = read([withBody({ terms: undefined })])
    const dialog = McpConfirmation({ approval, review, lang: 'en' })
    expect(textContent(dialog)).toContain('Signing is unavailable')
    const actions = descendants(dialog).filter(node => node.type === 'button')
    expect(actions.map(action => textContent(action))).toEqual(['Deny'])
    click(actions[0])
    expect(approval.finish).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('requires a new confirmation request when the displayed terms change', () => {
    vi.mocked(useRef).mockReturnValue({ current: undefined })
    const approval = mcpApproval()
    const first = read()!
    const updated = read([withBody({ terms: { ...input.terms, dailyLimit: 25 } })])!
    McpConfirmation({ approval, review: first, lang: 'en' })
    const after = McpConfirmation({ approval, review: updated, lang: 'en' })
    const updatedProps = componentProps(after, AgreementConfirmation)
    expect(textContent(AgreementConfirmation(updatedProps))).toContain('The details changed')
    expect(updatedProps.offer.terms.dailyLimit).toBe(25)
    expect(updatedProps.disabled).toBe(true)
    updatedProps.confirm()
    expect(approval.finish).not.toHaveBeenCalled()

    const retry = mcpApproval()
    const retryProps = componentProps(McpConfirmation({ approval: retry, review: updated, lang: 'en' }), AgreementConfirmation)
    expect(retryProps.disabled).toBe(false)
    retryProps.confirm()
    expect(retry.finish).toHaveBeenCalledExactlyOnceWith(true, updated.fingerprint)
  })

  it('keeps manual confirmation available when the other party has no profile', () => {
    const t = messages.en
    const confirm = vi.fn()
    const manual = AgreementConfirmation({
      open: true, kind: 'accept', offer: offer.body, did: consumer, t, disabled: false,
      profiles: { find: () => undefined, rootFor: () => undefined }, close: vi.fn(), confirm,
    })
    expect(textContent(PartyProfile(componentProps(manual, PartyProfile)))).toContain(t.noName)
    expect(textContent(manual)).toContain(t.approveConfirm)
    const button = signingButton(manual)!
    expect(button.props).toMatchObject({ disabled: false })
    click(button)
    expect(confirm).toHaveBeenCalledOnce()
  })
})
