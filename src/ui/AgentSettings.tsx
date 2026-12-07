import { useState } from 'preact/hooks'
import { errorText } from '../i18n'
import type { Messages } from '../i18n'
import type { AgentStatus, Market } from '../lib/market'

/** Where the provider's agent listens. The agent holds mistl's manage token; this form only holds the bridge token. */
export function AgentSettings({ market, status, t }: { market?: Market; status?: AgentStatus; t: Messages }) {
  const [error, setError] = useState<unknown>()
  const state = status?.state ?? 'off'
  const label = { off: t.agentOff, ok: t.agentOk, unreachable: t.agentUnreachable }[state]
  return <section class="panel form">
    <h2>{t.agentTitle}</h2>
    <p class="muted">{t.agentHelp}</p>
    <p role="status"><span class={'connection-dot ' + (state === 'ok' ? 'joined' : state === 'off' ? 'joining' : 'offline')} aria-hidden="true" />
      {label}{status?.url && <> · <code>{status.url}</code></>}</p>
    <form class="form" onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget
      const data = new FormData(form)
      try {
        market?.configureAgent({ url: String(data.get('url') ?? '').trim(), token: String(data.get('token') ?? '').trim() })
        setError(undefined)
        form.reset()
      } catch (failure) { setError(failure) }
    }}>
      <label>{t.agentUrl}<input name="url" type="url" inputMode="url" placeholder="http://127.0.0.1:18787" autoComplete="off"
        spellcheck={false} required defaultValue={status?.url} /></label>
      <label>{t.agentToken}<input name="token" type="password" autoComplete="off" spellcheck={false} required minLength={16} /></label>
      {error !== undefined && <p class="error" role="alert">{errorText(t, error)}</p>}
      <div class="actions">
        <button type="submit" class="primary">{t.save}</button>
        {state !== 'off' && <button type="button" onClick={() => { market?.configureAgent(undefined); setError(undefined) }}>{t.agentClear}</button>}
      </div>
    </form>
  </section>
}
