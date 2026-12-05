import { useState } from 'preact/hooks'
import type { ChatMessage } from '@tik-choco/mistai'
import type { Messages } from '../i18n'
import type { Lang } from '../lib/offers'

export type Trial = { url: string; model: string }

export function Chat({ trial, lang, t }: { trial: Trial; lang: Lang; t: Messages }) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [prompt, setPrompt] = useState('')
  const [pending, setPending] = useState('')
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')

  async function send(text: string) {
    const next: ChatMessage[] = [...messages, { role: 'user', content: text }]
    setPending(text)
    setPrompt('')
    setAnswer('')
    setError('')
    try {
      const { tryChat } = await import('../lib/ai')
      const content = await tryChat(trial.url, trial.model, next, lang, full => setAnswer(full))
      setMessages([...next, { role: 'assistant', content }])
    } catch (err) {
      setError(err instanceof Error ? err.message : t.error)
      setPrompt(current => current || text)
    } finally {
      setPending('')
      setAnswer('')
    }
  }

  return <section class="chat" aria-label={t.tryTitle}>
    <h3>{t.tryTitle}</h3>
    <code>{trial.url}</code>
    {(messages.length > 0 || pending) && <ol class="conversation" aria-label={t.conversation} aria-live="polite">
      {messages.map(({ role, content }, i) => <li key={i}><strong>{role === 'user' ? t.consumer : t.reply}</strong><p class="preline">{content}</p></li>)}
      {pending && <>
        <li><strong>{t.consumer}</strong><p class="preline">{pending}</p></li>
        <li><strong>{t.reply}</strong><p class="preline">{answer || t.generating}</p></li>
      </>}
    </ol>}
    {error && <p class="error" role="alert">{error}</p>}
    <form class="form" onSubmit={event => {
      event.preventDefault()
      if (prompt.trim() && !pending) void send(prompt.trim())
    }}>
      <label>{t.prompt}<textarea rows={2} maxLength={4000} required value={prompt} onInput={event => setPrompt(event.currentTarget.value)} /></label>
      <div><button type="submit" class="primary" disabled={!!pending}>{t.send}</button></div>
    </form>
  </section>
}
