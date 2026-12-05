import { useState } from 'preact/hooks'
import { storagePrefix } from '../crypto/identity'
import type { Messages } from '../i18n'
import type { Lang } from '../lib/offers'
import { object, roomIdLimit, roomIdValid } from '../lib/wire'
import { Chat } from './Chat'
import type { Trial } from './Chat'
import { CopyField, Heading } from './common'

export type Settings = { lang: Lang; theme: 'system' | 'light' | 'dark'; displayName: string; ai: Trial }
const key = storagePrefix + 'settings'
const networkPrefix = 'mist-network://'

export function getSettings(): Settings {
  let value: unknown
  try { value = JSON.parse(localStorage.getItem(key) ?? '') }
  catch { /* Unset or invalid preferences use defaults. */ }
  const valid = object(value) ? value : undefined
  return {
    lang: valid?.lang === 'ja' || valid?.lang === 'en' ? valid.lang : navigator.language.startsWith('ja') ? 'ja' : 'en',
    theme: valid?.theme === 'light' || valid?.theme === 'dark' ? valid.theme : 'system',
    displayName: typeof valid?.displayName === 'string' ? valid.displayName : '',
    ai: object(valid?.ai) && typeof valid.ai.url === 'string' && typeof valid.ai.model === 'string' ? { url: valid.ai.url, model: valid.ai.model } : { url: '', model: '' },
  }
}

export function persistSettings(settings: Settings) {
  localStorage.setItem(key, JSON.stringify(settings))
}

export function Preferences({ current, t, update }: { current: Settings; t: Messages; update(next: Settings): boolean }) {
  const [trial, setTrial] = useState<Trial>()
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>()
  return <>
    <Heading title={t.settings} />
    <div class="panel form">
      <div class="split">
        <label>{t.language}<select value={current.lang} onChange={event => {
          setFeedback(undefined)
          update({ ...current, lang: event.currentTarget.value === 'ja' ? 'ja' : 'en' })
        }}><option value="ja">日本語</option><option value="en">English</option></select></label>
        <label>{t.theme}<select value={current.theme} onChange={event => {
          const theme = event.currentTarget.value
          update({ ...current, theme: theme === 'light' || theme === 'dark' ? theme : 'system' })
        }}>
          <option value="system">{t.system}</option><option value="light">{t.light}</option><option value="dark">{t.dark}</option>
        </select></label>
      </div>
    </div>
    <section class="panel">
      <h2>{t.aiConnection}</h2>
      <p class="muted">{t.aiConfigHelp}</p>
      <form class="form" onSubmit={event => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const url = String(data.get('url') ?? '').trim()
        const model = String(data.get('model') ?? '').trim()
        const open = event.submitter instanceof HTMLButtonElement && event.submitter.value === 'trial'
        if ((url || open) && (!url.startsWith(networkPrefix) || !roomIdValid(url.slice(networkPrefix.length)))) {
          setFeedback({ error: true, text: t.invalidAiUrl })
          return
        }
        setFeedback(undefined)
        if (update({ ...current, ai: { url, model } })) {
          setFeedback({ error: false, text: t.saved })
          if (open) setTrial({ url, model })
          else setTrial(undefined)
        }
      }}>
        <label>{t.aiUrl}<input name="url" placeholder={networkPrefix} maxLength={networkPrefix.length + roomIdLimit} defaultValue={current.ai.url} spellcheck={false} /></label>
        <label>{t.optionalModel}<input name="model" maxLength={100} defaultValue={current.ai.model} /></label>
        <div class="actions"><button type="submit">{t.save}</button><button type="submit" value="trial" class="primary">{t.openTrial}</button></div>
      </form>
      {feedback && <p class={feedback.error ? 'error' : 'muted'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
      <p class="muted">{t.aiHelp}</p>
      {trial && <Chat key={trial.url + '/' + trial.model} trial={trial} t={t} lang={current.lang} />}
    </section>
  </>
}

export function Profile({ current, did, t, update }: { current: Settings; did: string; t: Messages; update(next: Settings): boolean }) {
  const [saved, setSaved] = useState(false)
  return <>
    <Heading title={t.profile} />
    <section class="panel form">
      <CopyField t={t} label="DID" value={did} />
      <p class="muted">{t.identityHelp}</p>
      <form class="form" onSubmit={event => {
        event.preventDefault()
        const displayName = String(new FormData(event.currentTarget).get('name') ?? '').trim()
        setSaved(update({ ...current, displayName }))
      }}>
        <label>{t.displayName}<input name="name" defaultValue={current.displayName} maxLength={100} onInput={() => setSaved(false)} /></label>
        <div class="actions"><button type="submit" class="primary">{t.save}</button>{saved && <span role="status">{t.saved}</span>}</div>
      </form>
    </section>
  </>
}
