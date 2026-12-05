import { storage_add_pinned, storage_get } from '@tik-choco/mistlib-web'
import { canonicalJson, compareRecords } from '@tik-choco/mistseed/envelope'
import type { DidSigner } from '@tik-choco/mistseed/envelope'
import { clearDelegation, loadDelegation, loadDelegationFor, pairWithMistl, subscribeDelegation } from '@tik-choco/mistseed/identity'
import type { DelegationV1 } from '@tik-choco/mistseed/identity'
import { ensureNode } from '@tik-choco/mistseed/node'
import {
  acceptProfileRecord, buildProfileEnvelope, ProfileError, publishSharedProfile, readSharedProfile,
  subscribeSharedProfile, USER_PROFILE_STORAGE_KEY,
} from '@tik-choco/mistseed/profile'
import type { AcceptedProfileRecord } from '@tik-choco/mistseed/profile'
import { createProfileImageSource, makeProfileImage } from '@tik-choco/mistseed/profile/image'
import { appName } from './mistClient'
import { encoder } from './wire'

export const profileImages = createProfileImageSource()
const shared = { app: appName }

function activeRoot(delegation?: DelegationV1) {
  const now = Date.now()
  if (delegation && Date.parse(delegation.iat) <= now && now < Date.parse(delegation.exp)) return delegation.root
}

export function openProfiles(signer: DidSigner, changed: () => void) {
  const records = new Map<string, AcceptedProfileRecord>()
  const bindings = new Map<string, DelegationV1>()
  let delegation: DelegationV1 | undefined
  let refresh = 0
  let expiry: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let loadedCid: string | undefined
  let loading: { cid: string; task: Promise<void> } | undefined

  function rootFor(leaf: string) {
    return activeRoot(leaf === signer.did ? delegation : bindings.get(leaf))
  }

  function scheduleExpiry() {
    clearTimeout(expiry)
    const now = Date.now()
    let deadline = Infinity
    for (const proof of [delegation, ...bindings.values()]) {
      if (!proof) continue
      for (const time of [Date.parse(proof.iat), Date.parse(proof.exp)]) {
        if (time > now) deadline = Math.min(deadline, time)
      }
    }
    if (Number.isFinite(deadline)) {
      expiry = setTimeout(() => {
        for (const [leaf, proof] of bindings) {
          if (Date.parse(proof.exp) <= Date.now()) bindings.delete(leaf)
        }
        changed()
        void readPointer()
        scheduleExpiry()
      }, Math.min(2_147_483_647, deadline - now))
    }
  }

  function bindVerifiedDelegation(proof: DelegationV1) {
    const previous = bindings.get(proof.leaf)
    if (disposed || proof.leaf === signer.did || !activeRoot(proof) || previous?.sig === proof.sig
      || (previous && Date.parse(previous.iat) > Date.parse(proof.iat))) return
    bindings.set(proof.leaf, proof)
    scheduleExpiry()
    changed()
  }

  function apply(record: AcceptedProfileRecord) {
    if (disposed) return
    if (record.envelope.delegation) bindVerifiedDelegation(record.envelope.delegation)
    const previous = records.get(record.person)
    if (previous && compareRecords(record, previous) <= 0) return
    records.set(record.person, record)
    changed()
  }

  async function receive(bytes: Uint8Array) {
    const record = await acceptProfileRecord(bytes)
    if (record.ok) apply(record)
  }

  function readPointer() {
    const cid = readSharedProfile(shared)?.cid
    if (!cid || cid === loadedCid || !/^[A-Za-z0-9:_-]{1,128}$/.test(cid)) return
    if (loading?.cid === cid) return loading.task
    const task = (async () => {
      await ensureNode()
      const record = await acceptProfileRecord(await storage_get(cid))
      if (!disposed && record.ok && cid === readSharedProfile(shared)?.cid
        && (record.person === signer.did || record.person === rootFor(signer.did))) {
        loadedCid = cid
        apply(record)
      }
    })().catch(() => {}).finally(() => { if (loading?.task === task) loading = undefined })
    loading = { cid, task }
    return task
  }

  async function reloadDelegation() {
    const turn = ++refresh
    const next = await loadDelegationFor(signer.did)
    if (disposed || turn !== refresh) return
    delegation = next
    scheduleExpiry()
    changed()
    void readPointer()
  }

  const stopDelegation = subscribeDelegation(() => { void reloadDelegation() })
  const stopProfile = subscribeSharedProfile(() => { void readPointer() }, shared)
  void reloadDelegation()

  function find(leaf: string) {
    const root = rootFor(leaf)
    return (root ? records.get(root) : undefined) ?? records.get(leaf)
  }

  async function save(displayName: string, file?: File, clearImage = false) {
    const image = file ? await makeProfileImage(file) : undefined
    const cid = image ? await profileImages.publish('profile-image', image.bytes) : undefined
    const publish = async () => {
      await reloadDelegation()
      await readPointer()
      const currentDelegation = activeRoot(delegation) ? delegation : undefined
      const previous = records.get(currentDelegation?.root ?? signer.did)
      const { imageCid, ...body } = find(signer.did)?.body ?? {}
      try {
        const record = await buildProfileEnvelope(signer, {
          delegation: currentDelegation,
          previous: previous && { rev: previous.envelope.rev, body: previous.body },
          body: {
            ...body, displayName: displayName.trim(),
            ...(!clearImage && imageCid ? { imageCid } : {}),
            ...(cid ? { imageCid: cid } : {}),
          },
          now: Date.now(),
        })
        const bytes = encoder.encode(canonicalJson(record))
        const accepted = await acceptProfileRecord(bytes)
        if (!accepted.ok) throw new Error('invalidProfile')
        await ensureNode()
        const stored = await storage_add_pinned('profile.json', bytes)
        publishSharedProfile(stored, shared)
        if (readSharedProfile(shared)?.cid !== stored) throw new Error('profileStorage')
        loadedCid = stored
        apply(accepted)
      } catch (error) {
        if (error instanceof ProfileError) throw new Error('invalidProfile', { cause: error })
        throw error
      }
    }
    await (navigator.locks ? navigator.locks.request(USER_PROFILE_STORAGE_KEY, publish) : publish())
  }

  return {
    find, rootFor, receive, bindVerifiedDelegation, save,
    delegation: () => activeRoot(delegation) ? delegation : undefined,
    currentRecord: () => find(signer.did)?.envelope,
    async pair(code: string) {
      const paired = await pairWithMistl({ code, leaf: signer.did, app: appName })
      if ((await loadDelegationFor(signer.did))?.sig !== paired.sig) throw new Error('pairingStorage')
      await reloadDelegation()
    },
    async unlink() {
      const current = delegation
      if (current && loadDelegation()?.sig === current.sig) {
        clearDelegation()
        if (loadDelegation()?.sig === current.sig) throw new Error('pairingStorage')
      }
      await reloadDelegation()
    },
    dispose() {
      disposed = true
      clearTimeout(expiry)
      stopProfile()
      stopDelegation()
    },
  }
}

export type ProfileDirectory = ReturnType<typeof openProfiles>
