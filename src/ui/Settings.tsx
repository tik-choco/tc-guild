import { LlmSettings, useLlmConfig, useRoomProviders } from '@tik-choco/mistai/preact'
import type { LlmSettingsLocalAdapter } from '@tik-choco/mistai/preact'
import '@tik-choco/mistai/ui.css'
import { AudioLines, Settings2, Sparkles, Terminal } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { storagePrefix } from '../crypto/identity'
import type { Messages } from '../i18n'
import type { Lang } from '../lib/offers'
import { object } from '../lib/wire'
import { Heading } from './common'
import type { SettingsTab } from './navigation'

export type Settings = { lang: Lang; theme: 'system' | 'light' | 'dark'; mcpEnabled: boolean; mcpWrites: boolean }
export const settingsKey = storagePrefix + 'settings'

export function getSettings(): Settings {
  let value: unknown
  try { value = JSON.parse(localStorage.getItem(settingsKey) ?? '') }
  catch { /* Unset or invalid preferences use defaults. */ }
  const valid = object(value) ? value : undefined
  return {
    lang: valid?.lang === 'ja' || valid?.lang === 'en' ? valid.lang : navigator.language.startsWith('ja') ? 'ja' : 'en',
    theme: valid?.theme === 'light' || valid?.theme === 'dark' ? valid.theme : 'system',
    mcpEnabled: valid?.mcpEnabled === true,
    mcpWrites: valid?.mcpEnabled === true && valid.mcpWrites === true,
  }
}

export function persistSettings(settings: Settings) {
  localStorage.setItem(settingsKey, JSON.stringify(settings))
}

export function useDarkTheme(theme: Settings['theme']) {
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const change = () => setSystemDark(media.matches)
    media.addEventListener('change', change)
    change()
    return () => media.removeEventListener('change', change)
  }, [])
  return theme === 'system' ? systemDark : theme === 'dark'
}

export function Preferences({ current, tab, t, update, showGuide, mcp }: {
  current: Settings; tab: SettingsTab; t: Messages; update(next: Settings): boolean; showGuide(): void; mcp: ComponentChildren
}) {
  return <>
    <Heading title={t.settings} />
    <nav class="settings-tabs" aria-label={t.settings}>
      <a href="#/settings" class="button" aria-current={tab === 'general' ? 'page' : undefined}><Settings2 size={16} aria-hidden="true" />{t.general}</a>
      <a href="#/settings/ai" class="button" aria-current={tab === 'ai' ? 'page' : undefined}><AudioLines size={16} aria-hidden="true" />{t.aiSettings}</a>
      <a href="#/settings/mcp" class="button" aria-current={tab === 'mcp' ? 'page' : undefined}><Terminal size={16} aria-hidden="true" />MCP</a>
    </nav>
    <div class="pane-enter" key={tab}>
      {tab === 'ai' && <AiSettings lang={current.lang} t={t} />}
      {tab === 'general' && <General current={current} t={t} update={update} showGuide={showGuide} />}
      {tab === 'mcp' && mcp}
    </div>
  </>
}

function General({ current, t, update, showGuide }: { current: Settings; t: Messages; update(next: Settings): boolean; showGuide(): void }) {
  return <section class="panel form">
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
    <div><button type="button" onClick={showGuide}><Sparkles size={16} aria-hidden="true" />{t.showGuide}</button></div>
  </section>
}

export function useAiNetwork(settingsOpen: boolean) {
  const { config } = useLlmConfig()
  const [preferences, setPreferences] = useState(localSettings.get)
  useEffect(() => localSettings.subscribe?.(() => setPreferences(localSettings.get())), [])
  useRoomProviders({ config, roomProvide: preferences.roomProvide, settingsOpen })
}

function AiSettings({ lang, t }: { lang: Lang; t: Messages }) {
  return <LlmSettings title={t.aiPanelTitle} locale={lang} tasks={[]} localSettings={localSettings}
    tabs={['connection', 'tasks', 'sharing']}
    headerSection={<div class="ai-intro"><p>{t.aiSettingsIntro}</p><p>{t.aiHelp}</p></div>} />
}

let local: ReturnType<LlmSettingsLocalAdapter['get']> = { tasks: {}, roomProvide: {}, recentModels: [] }
const listeners = new Set<() => void>()
const localSettings: LlmSettingsLocalAdapter = {
  get: () => local,
  set: value => { local = value; listeners.forEach(listener => listener()) },
  subscribe(listener) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}
