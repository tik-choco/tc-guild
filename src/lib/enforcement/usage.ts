import { canonicalJson } from '@tik-choco/mistseed/envelope'
import { signStringWithDidIdentity, verifyStringWithDid } from '@tik-choco/mistseed/identity/core'
import type { DidSigner } from '@tik-choco/mistsign/agreement'
import { fields, object } from '../wire'
import type { Contract } from './contract'

export const usageStates = ['active', 'ended', 'cancelled', 'conflict'] as const
export type UsageState = typeof usageStates[number]

/**
 * What the provider tells the consumer. `enforced` is true while the provider's grant is in place.
 * An `incomplete` count is a lower bound: the provider's event log had a gap, which is never read as zero.
 */
export type UsageReport = {
  issuedAt: number
  state: UsageState
  enforced: boolean
  start: number
  end: number
  dailyLimit: number
  used: number
  usedToday: number
  /** UTC day that `usedToday` and `remainingToday` refer to. */
  day: string
  remainingToday: number | null
  incomplete: boolean
}

export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)

const count = (value: unknown, max = 1_000_000_000): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= max

/** Accepts a report only if it restates the terms the consumer can derive from its own signed agreement. */
export function readUsageReport(value: unknown, contract: Contract, now = Date.now()): UsageReport | undefined {
  if (!fields(value, 'issuedAt', 'state', 'enforced', 'start', 'end', 'dailyLimit', 'used', 'usedToday', 'day',
    'remainingToday', 'incomplete')) return
  const { issuedAt, state, enforced, start, end, dailyLimit, used, usedToday, day, remainingToday, incomplete } = value
  if (!count(issuedAt, 8.64e15) || issuedAt > now + 300_000 || !usageStates.includes(state as UsageState)
    || typeof enforced !== 'boolean' || typeof incomplete !== 'boolean'
    || start !== contract.start || end !== contract.end || dailyLimit !== contract.dailyLimit
    || !count(used) || !count(usedToday) || usedToday > used || typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)
    || (remainingToday !== null && (!count(remainingToday) || remainingToday > contract.dailyLimit))
    || (incomplete && remainingToday !== null)) return
  return { issuedAt, state: state as UsageState, enforced, start, end, dailyLimit, used, usedToday, day, remainingToday, incomplete }
}

const signing = (id: string, report: UsageReport) => 'tc-guild:usage:v1\n' + canonicalJson({ id, report })

export const signUsage = (signer: DidSigner, id: string, report: UsageReport) =>
  signStringWithDidIdentity(signer, signing(id, report))

export async function verifyUsage(provider: string, id: string, report: UsageReport, signature: unknown) {
  if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return false
  try { return await verifyStringWithDid(provider, signing(id, report), signature) }
  catch { return false }
}

export type UsageEvent = { seq: number; did?: string; at: number; requests: number }
export type UsagePage = { events: UsageEvent[]; next: number; gap: boolean }

export function readUsagePage(body: unknown): UsagePage {
  const shape = () => new Error('usageShape')
  if (!object(body) || !Array.isArray(body.events) || !count(body.next, Number.MAX_SAFE_INTEGER)
    || typeof body.gap !== 'boolean') throw shape()
  const events = body.events.map((event): UsageEvent => {
    if (!object(event) || !count(event.seq, Number.MAX_SAFE_INTEGER) || typeof event.at !== 'string'
      || typeof event.service !== 'string' || typeof event.action !== 'string'
      || (event.did !== undefined && typeof event.did !== 'string')
      || !count(event.requests, Number.MAX_SAFE_INTEGER)) throw shape()
    const at = Date.parse(event.at)
    if (!Number.isFinite(at)) throw shape()
    // The feed also carries events for other services and callers without a verified peer DID.
    const did = event.service === 'ai' && event.action === 'infer' ? event.did : undefined
    return { seq: event.seq, did, at, requests: event.requests }
  })
  return { events, next: body.next, gap: body.gap }
}
