import { LlmSettings } from '@tik-choco/mistai/preact'
import type { LlmSettingsLocalAdapter } from '@tik-choco/mistai/preact'
import '@tik-choco/mistai/ui.css'
import { storagePrefix } from '../crypto/identity'
import type { Messages } from '../i18n'
import type { Lang } from '../lib/offers'
import { object } from '../lib/wire'
import { Heading } from './common'

export type Settings = { lang: Lang; theme: 'system' | 'light' | 'dark' }
const key = storagePrefix + 'settings'

export function getSettings(): Settings {
  let value: unknown
  try { value = JSON.parse(localStorage.getItem(key) ?? '') }
  catch { /* Unset or invalid preferences use defaults. */ }
  const valid = object(value) ? value : undefined
  return {
    lang: valid?.lang === 'ja' || valid?.lang === 'en' ? valid.lang : navigator.language.startsWith('ja') ? 'ja' : 'en',
    theme: valid?.theme === 'light' || valid?.theme === 'dark' ? valid.theme : 'system',
  }
}

export function persistSettings(settings: Settings) {
  localStorage.setItem(key, JSON.stringify(settings))
}

export function Preferences({ current, t, update }: { current: Settings; t: Messages; update(next: Settings): boolean }) {
  const header = <div class="panel form">
    <div class="split">
      <label>{t.language}<select value={current.lang} onChange={event =>
        update({ ...current, lang: event.currentTarget.value === 'ja' ? 'ja' : 'en' })
      }><option value="ja">日本語</option><option value="en">English</option></select></label>
      <label>{t.theme}<select value={current.theme} onChange={event => {
        const theme = event.currentTarget.value
        update({ ...current, theme: theme === 'light' || theme === 'dark' ? theme : 'system' })
      }}>
        <option value="system">{t.system}</option><option value="light">{t.light}</option><option value="dark">{t.dark}</option>
      </select></label>
    </div>
  </div>
  return <>
    <Heading title={t.settings} />
    {header}
    <LlmSettings title={t.aiConnection} locale={current.lang} tasks={[]} localSettings={localSettings}
      tabs={['connection', 'tasks']} />
    <p class="muted">{t.aiHelp}</p>
  </>
}

let local: ReturnType<LlmSettingsLocalAdapter['get']> = { tasks: {}, roomProvide: {}, recentModels: [] }
const localSettings: LlmSettingsLocalAdapter = {
  get: () => local,
  set: value => { local = value },
}
