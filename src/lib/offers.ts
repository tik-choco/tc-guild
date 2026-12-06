import { canonicalJson, compareRecords, recordDigest, signEnvelope, verifyEnvelope } from '@tik-choco/mistseed/envelope'
import type { RecordEnvelopeV2 } from '@tik-choco/mistseed/envelope'
import type { DidSigner } from '@tik-choco/mistsign/agreement'
import { encoder, fields, uuid, validDid } from './wire'

export const offerLimits = { title: 100, description: 1500, name: 100, modelDescription: 240, models: 8, tags: 10, tag: 32, notes: 400, bytes: 10_000 }
export type Lang = 'ja' | 'en'
export type OfferInput = {
  title: string
  description: string
  models: { name: string; description: string }[]
  terms: { durationDays: number; dailyLimit: number; notes: string }
  tags: string[]
  lang: Lang
}
type OfferVersion = { id: string; providerDid: string; createdAt: number }
export type Offer = OfferVersion & OfferInput & { providerName: string }
export type ListedOffer = RecordEnvelopeV2 & { op: 'put'; body: Offer }
export type OfferRecord = ListedOffer | (RecordEnvelopeV2 & { op: 'delete'; body: OfferVersion })
export const offerType = 'tc-guild:offer'

const offerKey = (offer: OfferVersion) => offer.providerDid + '/' + offer.id

export const listed = (record: OfferRecord): record is ListedOffer => record.op === 'put'

export function matchesOffer(offer: Offer, query: string, tag: string, providerName = offer.providerName) {
  if (tag && !offer.tags.includes(tag)) return false
  const index = [offer.title, offer.description, providerName, ...offer.tags,
    ...offer.models.flatMap(model => [model.name, model.description])]
  return index.some(text => text.toLowerCase().includes(query))
}

const text = (value: unknown, limit: number, nonempty = true): value is string =>
  typeof value === 'string' && value.length <= limit && (!nonempty || value.trim().length > 0)

const positive = (value: unknown, limit: number): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= limit

function validOffer(value: unknown, op: 'put' | 'delete'): value is Offer | OfferVersion {
  const versionKeys = ['id', 'providerDid', 'createdAt']
  const liveKeys = ['providerName', 'title', 'description', 'models', 'terms', 'tags', 'lang']
  if (!fields(value, ...versionKeys, ...(op === 'put' ? liveKeys : []))) return false
  if (!uuid(value.id) || !validDid(value.providerDid) || !positive(value.createdAt, 8.64e15)) return false
  if (op === 'delete') return true
  const { providerName, title, description, models, terms, tags, lang } = value
  return text(providerName, 128, false)
    && text(title, offerLimits.title) && text(description, offerLimits.description)
    && Array.isArray(models) && models.length > 0 && models.length <= offerLimits.models
    && models.every(model => fields(model, 'name', 'description') && text(model.name, offerLimits.name)
      && text(model.description, offerLimits.modelDescription, false))
    && new Set(models.map(model => model.name)).size === models.length
    && fields(terms, 'durationDays', 'dailyLimit', 'notes') && positive(terms.durationDays, 3650)
    && positive(terms.dailyLimit, 1_000_000) && text(terms.notes, offerLimits.notes, false)
    && Array.isArray(tags) && tags.length <= offerLimits.tags && new Set(tags).size === tags.length
    && tags.every(tag => text(tag, offerLimits.tag) && tag.trim() === tag)
    && (lang === 'ja' || lang === 'en')
}

export const validListedOfferBody = (value: unknown): value is Offer => validOffer(value, 'put')

export async function readOffer(raw: string | Uint8Array): Promise<OfferRecord | undefined> {
  if ((typeof raw === 'string' ? encoder.encode(raw).length : raw.length) > offerLimits.bytes) return
  const result = await verifyEnvelope(raw, { channel: 'record' })
  if (!result.ok) return
  const { envelope: record } = result
  // Guild records use leaf ownership and an exact public schema, including for deletion.
  if (!fields(record, 'v', 'kind', 'type', 'fromId', 'personId', 'ts', 'body', 'collection', 'recordId', 'rev', 'op', 'signature')
    || record.collection !== offerType || record.type !== offerType
    || !validOffer(record.body, record.op) || record.body.providerDid !== result.leaf
    || record.recordId !== offerKey(record.body) || record.ts < record.body.createdAt) return
  return record as OfferRecord
}

export async function writeOffer(
  signer: DidSigner, input: OfferInput | undefined, providerName: string, previous?: OfferRecord, now = Date.now(),
): Promise<OfferRecord> {
  if (previous && previous.fromId !== signer.did) throw new Error('notOwner')
  if (previous?.op === 'delete' || (!previous && !input)) throw new Error('offerUnavailable')
  const version = {
    providerDid: signer.did,
    id: previous?.body.id ?? crypto.randomUUID(),
    createdAt: previous?.body.createdAt ?? now,
  }
  const op = input ? 'put' : 'delete'
  const body = input ? { ...input, ...version, providerName } : version
  if (!validOffer(body, op)) throw new Error('invalidOffer')
  try {
    const record = await signEnvelope(signer, {
      kind: 'record', collection: offerType, type: offerType, recordId: offerKey(version), op,
      ts: Math.max(now, previous?.ts ?? now), rev: (previous?.rev ?? 0) + 1, body,
    })
    if (encoder.encode(canonicalJson(record)).length <= offerLimits.bytes) return record as OfferRecord
  } catch { /* Invalid strings or an exhausted revision cannot be published. */ }
  throw new Error('invalidOffer')
}

export async function supersedesOffer(candidate: OfferRecord, current?: OfferRecord) {
  if (!current) return true
  if (candidate.recordId !== current.recordId || candidate.body.createdAt !== current.body.createdAt) return false
  // Deletion is final for this ID, even when a concurrent or replayed put has a higher revision.
  if (candidate.op !== current.op) return candidate.op === 'delete'
  const [next, prior] = await Promise.all([recordDigest(candidate), recordDigest(current)])
  return compareRecords({ envelope: candidate, digest: next }, { envelope: current, digest: prior }) > 0
}
