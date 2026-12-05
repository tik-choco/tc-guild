import { useEffect, useState } from 'preact/hooks'
import { AudioLines, Send } from 'lucide-preact'
import { MESSAGES_EN, MESSAGES_JA } from '@tik-choco/mistai'
import type { ChatMessage } from '@tik-choco/mistai'
import { ConsumerStatusIndicator } from '@tik-choco/mistai/preact'
import type { Messages } from '../i18n'
import type { Lang } from '../lib/offers'
import { createTrialChat } from '../lib/ai'

export function Chat({ roomId, model, lang, t }: { roomId: string; model: string; lang: Lang; t: Messages }) {
  const [trial] = useState(() => createTrialChat(roomId))
  const [status, setStatus] = useState(trial.status)
  useEffect(() => {
    const stop = trial.subscribe(setStatus)
    void trial.connect()
    return () => { stop(); trial.close() }
  }, [trial])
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
      const content = await trial.request(model, next, lang, setAnswer)
      setMessages([...next, { role: 'assistant', content }])
    } catch (err) {
      setError(err instanceof Error ? err.message : t.error)
      setPrompt(current => current || text)
    } finally {
      setPending('')
      setAnswer('')
    }
  }

  return <section class="chat pane-enter" aria-label={t.tryTitle}>
    <div class="section-heading">
      <h3><AudioLines size={18} aria-hidden="true" />{t.tryTitle}</h3>
      <ConsumerStatusIndicator status={status} messages={lang === 'ja' ? MESSAGES_JA : MESSAGES_EN} />
    </div>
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
      <div><button type="submit" class="primary" disabled={!!pending}><Send size={16} aria-hidden="true" />{t.send}</button></div>
    </form>
  </section>
}
