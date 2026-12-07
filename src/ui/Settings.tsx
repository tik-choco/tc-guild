import { emptyLlmConfig, isModelRef, loadLlmConfig, migrateSharedLlmConfig, subscribeLlmConfig } from '@tik-choco/mistai/llm-config'
import type { ModelRefV1, SharedLlmConfigV1 } from '@tik-choco/mistai/llm-config'
import { LlmSettings, useRoomProviders } from '@tik-choco/mistai/preact'
import type { LlmSettingsLocalAdapter } from '@tik-choco/mistai/preact'
import '@tik-choco/mistai/ui.css'
import { ArrowLeft, AudioLines, Settings2, ShieldCheck, Sparkles, Terminal } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { storagePrefix } from '../crypto/identity'
import type { Messages } from '../i18n'
import { provideOfferModels } from '../lib/offerModels'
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

export function Preferences({ current, tab, t, update, showGuide, mcp, agent, returnTo }: {
  current: Settings; tab: SettingsTab; t: Messages; update(next: Settings): boolean; showGuide(): void
  mcp: ComponentChildren; agent: ComponentChildren
  /** The offer form settings was opened from. */
  returnTo?: string
}) {
  return <>
    <Heading title={t.settings}>
      {returnTo && <a href={returnTo} class="button primary" data-testid="back-to-offer"><ArrowLeft size={16} aria-hidden="true" />{t.backToOffer}</a>}
    </Heading>
    <nav class="settings-tabs" aria-label={t.settings}>
      <a href="#/settings" class="button" aria-current={tab === 'general' ? 'page' : undefined}><Settings2 size={16} aria-hidden="true" />{t.general}</a>
      <a href="#/settings/ai" class="button" aria-current={tab === 'ai' ? 'page' : undefined}><AudioLines size={16} aria-hidden="true" />{t.aiSettings}</a>
      <a href="#/settings/mcp" class="button" aria-current={tab === 'mcp' ? 'page' : undefined}><Terminal size={16} aria-hidden="true" />MCP</a>
      <a href="#/settings/agent" class="button" aria-current={tab === 'agent' ? 'page' : undefined}><ShieldCheck size={16} aria-hidden="true" />{t.agentTab}</a>
    </nav>
    <div class="pane-enter" key={tab}>
      {tab === 'ai' && <AiSettings lang={current.lang} t={t} />}
      {tab === 'general' && <General current={current} t={t} update={update} showGuide={showGuide} />}
      {tab === 'mcp' && mcp}
      {tab === 'agent' && agent}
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
  const [stored, setStored] = useState(loadLlmConfig)
  const config = useMemo(() => {
    const snapshot = stored ? structuredClone(stored) : emptyLlmConfig()
    migrateSharedLlmConfig(snapshot)
    return snapshot
  }, [stored])
  const [preferences, setPreferences] = useState(localSettings.get)
  useEffect(() => localSettings.subscribe?.(() => setPreferences(localSettings.get())), [])
  useEffect(() => {
    const update = (next: SharedLlmConfigV1 | null) => setStored(current =>
      JSON.stringify(current) === JSON.stringify(next) ? current : next)
    const stop = subscribeLlmConfig(update)
    update(loadLlmConfig())
    return stop
  }, [])
  useRoomProviders({ config, roomProvide: preferences.roomProvide, settingsOpen })
  return { config, roomProvide: preferences.roomProvide }
}

export function provideModels(refs: ModelRefV1[], label: string) {
  return provideOfferModels(refs, label, localSettings)
}

function AiSettings({ lang, t }: { lang: Lang; t: Messages }) {
  return <LlmSettings title={t.aiPanelTitle} locale={lang} tasks={[]} localSettings={localSettings}
    tabs={['connection', 'tasks', 'sharing']}
    headerSection={<div class="ai-intro"><p>{t.aiSettingsIntro}</p><p>{t.aiHelp}</p></div>} />
}

const roomProvideKey = storagePrefix + 'room-provide'
type RoomProvide = ReturnType<LlmSettingsLocalAdapter['get']>['roomProvide']

function loadRoomProvide(): RoomProvide {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(roomProvideKey) ?? 'null')
    if (object(value)) return Object.fromEntries(Object.entries(value).flatMap(([id, room]) =>
      object(room) && Array.isArray(room.shared) ? [[id, {
        enabled: room.enabled === true, shared: room.shared.filter(isModelRef), supportsTools: room.supportsTools === true,
      }]] : []))
  } catch { /* Use in-memory settings if session storage is unavailable. */ }
  return {}
}

let local: ReturnType<LlmSettingsLocalAdapter['get']> = { tasks: {}, roomProvide: loadRoomProvide(), recentModels: [] }
const listeners = new Set<() => void>()
const localSettings: LlmSettingsLocalAdapter = {
  get: () => local,
  set(value) {
    if (value.roomProvide !== local.roomProvide) {
      try { sessionStorage.setItem(roomProvideKey, JSON.stringify(value.roomProvide)) }
      catch { /* Providing still works in this tab while the app is open. */ }
    }
    local = value
    listeners.forEach(listener => listener())
  },
  subscribe(listener) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}
