import { canonicalJson } from '@tik-choco/mistsign'
import type { DidSigner } from '@tik-choco/mistsign/agreement'
import { encoder, fields, sign, uuid, validDid, verify } from './wire'
import type { Signed } from './wire'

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
type OfferVersion = { id: string; providerDid: string; createdAt: number; updatedAt: number }
export type Offer = OfferVersion & OfferInput & { providerName: string; deleted: false }
export type Tombstone = OfferVersion & { deleted: true }
export type OfferRecord = Signed<'offer', Offer | Tombstone>
export type ListedOffer = Signed<'offer', Offer>

export const offerKey = (offer: OfferVersion) => offer.providerDid + '/' + offer.id

export const listed = (record: OfferRecord): record is ListedOffer => !record.payload.deleted

const text = (value: unknown, limit: number, nonempty = true): value is string =>
  typeof value === 'string' && value.length <= limit && (!nonempty || value.trim().length > 0)

const positive = (value: unknown, limit: number): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= limit

function validOffer(value: unknown): value is Offer | Tombstone {
  const versionKeys = ['id', 'providerDid', 'createdAt', 'updatedAt', 'deleted']
  const liveKeys = ['providerName', 'title', 'description', 'models', 'terms', 'tags', 'lang']
  if (!fields(value, ...versionKeys) && !fields(value, ...versionKeys, ...liveKeys)) return false
  if (!uuid(value.id) || !validDid(value.providerDid) || !positive(value.createdAt, 8.64e15)
    || !positive(value.updatedAt, 8.64e15) || value.updatedAt < value.createdAt) return false
  if (value.deleted === true) return fields(value, ...versionKeys)
  const { providerName, title, description, models, terms, tags, lang } = value
  return value.deleted === false && text(providerName, offerLimits.name, false)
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

export async function readOffer(value: unknown): Promise<OfferRecord | undefined> {
  if (!fields(value, 'v', 'kind', 'from', 'payload', 'signature') || !validOffer(value.payload)
    || value.from !== value.payload.providerDid) return
  try {
    if (encoder.encode(canonicalJson(value)).length > offerLimits.bytes) return
    const checked = await verify(value, 'offer')
    if (checked) return { ...checked, payload: value.payload }
  } catch { /* Bad data is ignored. */ }
}

export async function writeOffer(
  signer: DidSigner, input: OfferInput | undefined, providerName: string, previous?: OfferRecord, now = Date.now(),
): Promise<OfferRecord> {
  if (previous && previous.payload.providerDid !== signer.did) throw new Error('notOwner')
  if (previous?.payload.deleted || (!previous && !input)) throw new Error('offerUnavailable')
  const last = previous?.payload
  const version = {
    providerDid: signer.did,
    id: last?.id ?? crypto.randomUUID(),
    createdAt: last?.createdAt ?? now,
    updatedAt: last ? Math.max(last.updatedAt + 1, now) : now,
  }
  const payload = input ? { ...input, ...version, providerName, deleted: false as const } : { ...version, deleted: true as const }
  if (!validOffer(payload)) throw new Error('invalidOffer')
  const record = await sign(signer, 'offer', payload)
  if (encoder.encode(canonicalJson(record)).length > offerLimits.bytes) throw new Error('invalidOffer')
  return record
}

export function supersedesOffer(candidate: OfferRecord, current?: OfferRecord) {
  if (!current) return true
  if (offerKey(candidate.payload) !== offerKey(current.payload)
    || candidate.payload.createdAt !== current.payload.createdAt) return false
  if (candidate.payload.deleted !== current.payload.deleted) return candidate.payload.deleted
  return candidate.payload.updatedAt > current.payload.updatedAt
    || candidate.payload.updatedAt === current.payload.updatedAt && candidate.signature > current.signature
}
