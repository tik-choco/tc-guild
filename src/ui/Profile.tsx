import { pairingError } from '@tik-choco/mistseed/identity'
import type { ProfileBody } from '@tik-choco/mistseed/profile'
import { sniffImage } from '@tik-choco/mistseed/profile/image'
import { BadgeCheck, UserRound } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { errorText } from '../i18n'
import type { Messages } from '../i18n'
import type { Lang } from '../lib/offers'
import { profileImages } from '../lib/profiles'
import type { ProfileDirectory } from '../lib/profiles'
import { CopyButton, CopyField, Heading } from './common'

export function ProfileAvatar({ profile, name }: { profile?: ProfileBody; name?: string }) {
  const cid = profile?.imageCid
  const [image, setImage] = useState<{ cid: string; url: string }>()
  useEffect(() => {
    if (!cid) return
    let active = true
    let url: string | undefined
    void profileImages.get(cid).then(bytes => {
      if (!active) return
      url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: sniffImage(bytes) ?? '' }))
      setImage({ cid, url })
    }).catch(() => {})
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [cid])
  if (image && image.cid === cid) return <img class="profile-avatar" alt="" src={image.url} width="48" height="48" />
  const mark = profile?.emoji || [...(profile?.displayName ?? name ?? '').trim()][0]
  return <span class="profile-avatar avatar-fallback" aria-hidden="true"
    style={profile?.color ? { backgroundColor: profile.color } : undefined}>{mark ? <span>{mark}</span> : <UserRound size={23} />}</span>
}

export function PartyProfile({ did, label, profiles, fallbackName, showFullDid, t }: {
  did: string; label: string; profiles: Pick<ProfileDirectory, 'find' | 'rootFor'>; fallbackName?: string; showFullDid?: boolean; t: Messages
}) {
  const profile = profiles.find(did)?.body
  const name = profile?.displayName || fallbackName
  return <div class="provider-profile">
    <ProfileAvatar profile={profile} name={name} />
    <div>
      <small>{label}</small>
      <div class="party-name"><strong>{name || t.noName}</strong>
        {profiles.rootFor(did) && <span class="verified"><BadgeCheck size={15} aria-hidden="true" />{t.verified}</span>}
      </div>
      <div class="party-id"><code>{showFullDid ? did : did.slice(0, 15) + '…' + did.slice(-6)}</code>
        <CopyButton value={did} label="DID" t={t} compact />
      </div>
    </div>
  </div>
}

function ProfileFields({ current, t }: { current?: ProfileBody; t: Messages }) {
  return <>
    <label>{t.displayName}<input name="name" defaultValue={current?.displayName} maxLength={128} required /></label>
    <label>{t.profileImage}<input name="image" type="file" accept="image/png,image/jpeg,image/webp" /></label>
    {current?.imageCid && <label class="checkbox"><input name="clearImage" type="checkbox" />{t.clearProfileImage}</label>}
  </>
}

function saveProfileForm(form: HTMLFormElement, profiles: ProfileDirectory) {
  const data = new FormData(form)
  const file = data.get('image')
  return profiles.save(String(data.get('name') ?? ''), file instanceof File && file.size ? file : undefined, data.has('clearImage'))
}

export function ProfileSetup({ profiles, t }: { profiles: ProfileDirectory; t: Messages }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <section class="panel profile-setup" aria-labelledby="profile-setup-title">
    <h2 id="profile-setup-title">{t.setupProfile}</h2>
    <p class="muted">{t.setupProfileHelp}</p>
    <form class="form" data-testid="offer-profile-form" onSubmit={event => {
      event.preventDefault()
      if (busy) return
      setBusy(true)
      setError('')
      void saveProfileForm(event.currentTarget, profiles).catch(error => setError(errorText(t, error))).finally(() => setBusy(false))
    }}>
      <div class="split"><ProfileFields t={t} /></div>
      {error && <p class="error" role="alert">{error}</p>}
      <div><button type="submit" data-testid="offer-profile-save" disabled={busy}>{t.saveProfile}</button></div>
    </form>
  </section>
}

export function Profile({ did, profiles, lang, t }: { did: string; profiles: ProfileDirectory; lang: Lang; t: Messages }) {
  const current = profiles.find(did)
  const delegation = profiles.delegation()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [code, setCode] = useState('')

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setSaved(false)
    try { await action() }
    catch (error) { setError(errorText(t, error)) }
    finally { setBusy(false) }
  }

  return <>
    <Heading title={t.profile} />
    <section class="panel form">
      <CopyField t={t} label="DID" value={did} />
      <p class="muted">{t.identityHelp}</p>
      <ProfileAvatar profile={current?.body} />
      <form class="form" key={current?.digest} onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        void run(async () => {
          await saveProfileForm(form, profiles)
          form.reset()
          setSaved(true)
        })
      }}>
        <ProfileFields current={current?.body} t={t} />
        <div class="actions"><button type="submit" class="primary" disabled={busy}>{t.save}</button>{saved && <span role="status">{t.saved}</span>}</div>
      </form>
    </section>
    <section class="panel form" aria-labelledby="mistl-title" aria-busy={busy}>
      <h2 id="mistl-title">{t.mistlPairing}</h2>
      <p class="muted">{t.pairingHelp}</p>
      {delegation && <>
        <CopyField label={t.verifiedPerson} t={t} value={delegation.root} />
        <p class="muted">{t.pairingExpiry} <time dateTime={delegation.exp}>{new Date(delegation.exp).toLocaleString(lang)}</time></p>
        <div><button type="button" disabled={busy} onClick={() => { void run(profiles.unlink) }}>{t.unlinkPairing}</button></div>
      </>}
      <form class="form" onSubmit={event => {
        event.preventDefault()
        void run(async () => {
          try { await profiles.pair(code) }
          catch (error) {
            if (error instanceof Error && error.message === 'pairingStorage') throw error
            const reason = pairingError(error)
            throw new Error(reason === 'code' ? 'pairingCodeInvalid' : reason === 'timeout' ? 'pairingTimeout' : 'pairingFailed', { cause: error })
          }
          setCode('')
        })
      }}>
        <label>{t.pairingCode}<input value={code} autoComplete="off" spellcheck={false} required maxLength={32}
          placeholder="XXXX-XXXX-XXXX-XXXX" onInput={event => setCode(event.currentTarget.value)} /></label>
        <div><button class="primary" type="submit" disabled={busy}>{t.pair}</button></div>
      </form>
    </section>
    {error && <p class="error" role="alert">{error}</p>}
  </>
}
