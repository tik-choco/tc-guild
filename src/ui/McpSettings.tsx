import { Switch } from '@tik-choco/mistai/preact'
import { AlertTriangle, Terminal } from 'lucide-preact'
import { useRef, useState } from 'preact/hooks'
import type { PendingApproval, useAgentTools } from '../lib/agent-tools/provider'
import type { guildTools } from '../lib/agent-tools/tools'
import type { Lang } from '../lib/offers'
import type { Rental } from '../lib/rentals'
import { Dialog } from './common'
import type { Settings } from './Settings'

const translations = {
  ja: {
    label: 'MCP Gateway', intro: 'mistl とペアリングして、エージェントから TC Guild の機能を使えます。',
    enable: 'MCP を有効にする', writes: '書き込みツールを公開する',
    writeHelp: '書き込みは初期状態で無効です。有効化すると、Gateway での許可に加えて操作ごとにブラウザーで確認が必要になります。',
    setup: 'mistl のデーモンを起動し、外部ネットワーク接続を有効にします。次のコマンドで発行したコードを入力し、CLI で接続元と tc-guild の公開ツールを確認してください。',
    grant: '書き込みを許可するには、CLI で対象の権限と変更後のツール一覧を承認してください。',
    code: 'ワンタイムコード', pair: 'ペアリング', unpair: 'ペアリングを解除', fingerprint: 'Gateway のフィンガープリント',
    disabled: '無効', loading: '準備中…', unpaired: '未ペアリング', connecting: '接続中…', connected: 'Gateway に接続済み', error: 'Gateway に接続できませんでした。',
    failed: 'ペアリング情報を更新できませんでした。コードや CLI の状態を確認してください。',
    tools: '公開ツール', read: '読み取り', write: '書き込み', destructive: '高リスク', off: '無効',
    confirm: 'MCP 操作を確認', confirmHelp: 'エージェントが次の操作をリクエストしました。',
    approveWarning: '契約に署名し、契約相手に Room ID を送ります。',
    rejectWarning: '申込みを拒否して署名します。',
    consumer: '利用者', arguments: '操作の内容', deny: '許可しない', allow: 'この操作を許可', close: '閉じる',
    titles: {
      'offer.list': '出品の検索・一覧', 'offer.get': '出品詳細', 'agreement.list': 'マイ契約', 'request.list': '受信した申込み',
      'offer.create': '出品の作成', 'offer.update': '出品の更新', 'request.approve': '申込みを承認', 'request.reject': '申込みを拒否',
    },
  },
  en: {
    label: 'MCP Gateway', intro: 'Pair with mistl to give an agent access to TC Guild tools.',
    enable: 'Enable MCP', writes: 'Publish write tools',
    writeHelp: 'Write tools are off by default. When enabled, each operation still requires gateway permission and confirmation in this browser.',
    setup: 'Start the mistl daemon and enable external networking. Enter the one-time code from the following command, then review the origin and the tc-guild tool catalog in the CLI.',
    grant: 'To allow writes, approve the corresponding permissions and the updated catalog in the CLI.',
    code: 'One-time code', pair: 'Pair', unpair: 'Unpair', fingerprint: 'Gateway fingerprint',
    disabled: 'Disabled', loading: 'Getting ready…', unpaired: 'Unpaired', connecting: 'Connecting…', connected: 'Connected to gateway', error: 'Could not connect to the gateway.',
    failed: 'Could not update the pairing. Check the code and the CLI status.',
    tools: 'Tools', read: 'Read', write: 'Write', destructive: 'High risk', off: 'Disabled',
    confirm: 'Review MCP operation', confirmHelp: 'An agent has requested the following operation.',
    approveWarning: 'This signs the agreement and sends the Room ID to the contracting consumer.',
    rejectWarning: 'This signs and sends a final rejection of the request.',
    consumer: 'Consumer', arguments: 'Operation details', deny: 'Deny', allow: 'Allow this operation', close: 'Close',
    titles: {
      'offer.list': 'Search and list offers', 'offer.get': 'Get offer details', 'agreement.list': 'My agreements', 'request.list': 'Incoming requests',
      'offer.create': 'Publish an offer', 'offer.update': 'Update an offer', 'request.approve': 'Approve a request', 'request.reject': 'Reject a request',
    },
  },
}

function title(lang: Lang, name: string, fallback?: string) {
  const names: Record<string, string> = translations[lang].titles
  return Object.hasOwn(names, name) ? names[name] : fallback ?? name
}

export function McpSettings({ current, update, runtime, tools }: {
  current: Settings; update(next: Settings): boolean
  runtime: ReturnType<typeof useAgentTools>; tools: ReturnType<typeof guildTools> | undefined
}) {
  const copy = translations[current.lang]
  const { provider, status } = runtime
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const actionPending = useRef(false)
  const paired = status.state === 'connected' || !!status.fingerprint
  const canPair = !!provider && !busy && status.state !== 'connecting' && !!code.trim()

  async function run(action: () => Promise<void>) {
    if (actionPending.current) return
    actionPending.current = true
    setBusy(true)
    setFailed(false)
    try { await action(); setCode('') }
    catch { setFailed(true) }
    finally { actionPending.current = false; setBusy(false) }
  }

  const statusText = !current.mcpEnabled ? copy.disabled : !provider && status.state === 'unpaired' ? copy.loading : copy[status.state]
  return <section class="panel form" aria-labelledby="mcp-title">
    <div class="section-heading"><h2 id="mcp-title"><Terminal size={18} aria-hidden="true" /> {copy.label}</h2></div>
    <p class="muted">{copy.intro}</p>
    <div class="switch-row">
      <Switch label={copy.enable} checked={current.mcpEnabled} onChange={mcpEnabled => {
        if (update({ ...current, mcpEnabled, mcpWrites: mcpEnabled && current.mcpWrites })) { setFailed(false); setCode('') }
      }} />
      <span>{copy.enable}</span>
    </div>
    {current.mcpEnabled && <>
      <div class="switch-row">
        <Switch label={copy.writes} checked={current.mcpWrites} onChange={mcpWrites => {
          if (update({ ...current, mcpWrites })) setFailed(false)
        }} />
        <span>{copy.writes}</span>
      </div>
      <p class="muted">{copy.writeHelp}</p>
    </>}
    <p class="mcp-status" role="status"><span class={'connection-dot ' + (current.mcpEnabled && status.state === 'connected' ? 'joined' : '')} />{statusText}</p>
    {current.mcpEnabled && <>
      {status.fingerprint && <p class="muted">{copy.fingerprint} <code>{status.fingerprint}</code></p>}
      {!paired && <>
        <p class="muted">{copy.setup}</p>
        <code class="mcp-command">mistl mcp pair{current.mcpWrites ? ' --write --destructive' : ''}</code>
        <form class="form" onSubmit={event => {
          event.preventDefault()
          if (canPair && provider) void run(() => provider.pair(code.trim()))
        }}>
          <label>{copy.code}<input name="mcp-code" type="password" value={code} maxLength={256} autocomplete="off" spellcheck={false}
            disabled={!provider || busy || status.state === 'connecting'} onInput={event => setCode(event.currentTarget.value)} /></label>
          <div><button type="submit" class="primary" disabled={!canPair}>{copy.pair}</button></div>
        </form>
      </>}
      {paired && current.mcpWrites && <p class="muted">{copy.grant}</p>}
      {provider && (paired || status.state === 'error') && <div>
        <button type="button" disabled={busy} onClick={() => { void run(() => provider.unpair()) }}>{copy.unpair}</button>
      </div>}
      {failed && <p class="error" role="alert">{copy.failed}</p>}
    </>}
    {!!tools?.length && <div>
      <h3>{copy.tools}</h3>
      <ul class="mcp-tools">
        {tools.map(({ name, risk, definition }) => {
          const available = current.mcpEnabled && (risk === 'read' || current.mcpWrites)
          return <li key={name}>
            <div>{title(current.lang, name, definition.title)} <code>{name}</code></div>
            <span class="state">{copy[risk]}{available ? '' : ' · ' + copy.off}</span>
          </li>
        })}
      </ul>
    </div>}
  </section>
}

export function McpConfirmation({ approval, lang, rental }: { approval?: PendingApproval; lang: Lang; rental?: Rental }) {
  const copy = translations[lang]
  const last = useRef<{ request: PendingApproval['request']; target?: { title: string; consumer: string } }>()
  if (approval) last.current = {
    request: approval.request,
    target: rental && { title: rental.offer.body.title, consumer: rental.context.consumer },
  }
  const request = last.current?.request
  const target = last.current?.target
  return <Dialog open={!!approval} title={copy.confirm} closeLabel={copy.close} onClose={() => approval?.finish(false)}>
    {request && <>
      <div class="ob-body">
        <h2 class="ob-step-head"><AlertTriangle size={21} aria-hidden="true" />{copy.confirm}</h2>
        <p>{copy.confirmHelp}</p>
        <strong>{title(lang, request.name, request.definition.title)}</strong>
        {request.name === 'request.approve' && <p>{copy.approveWarning}</p>}
        {request.name === 'request.reject' && <p>{copy.rejectWarning}</p>}
        {target && <div>
          <strong>{target.title}</strong>
          <p>{copy.consumer} <code>{target.consumer}</code></p>
        </div>}
        <details open>
          <summary>{copy.arguments}</summary>
          <pre class="mcp-arguments" tabIndex={0}>{JSON.stringify(request.arguments, null, 2)}</pre>
        </details>
      </div>
      <footer class="ob-footer mcp-confirm-actions">
        <div class="actions">
          <button type="button" onClick={() => approval?.finish(false)} autoFocus>{copy.deny}</button>
          <button type="button" class="primary" onClick={() => approval?.finish(true)}>{copy.allow}</button>
        </div>
      </footer>
    </>}
  </Dialog>
}
