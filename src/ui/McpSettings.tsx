import { Switch } from '@tik-choco/mistai/preact'
import { AlertTriangle, Terminal } from 'lucide-preact'
import { useRef, useState } from 'preact/hooks'
import { messages } from '../i18n'
import type { PendingApproval, useAgentTools } from '../lib/agent-tools/provider'
import { reviewTarget } from '../lib/agent-tools/review'
import type { Review } from '../lib/agent-tools/review'
import type { guildTools } from '../lib/agent-tools/tools'
import type { Lang } from '../lib/offers'
import { AgreementConfirmation } from './AgreementConfirmation'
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
    requestedBy: '要求元', gateway: 'ペアリング済みゲートウェイ',
    unavailable: '契約条件または相手のプロフィールを読み込めません。内容が表示されるまで署名できません。',
    changed: '確認中に内容が更新されました。署名するには、この依頼を閉じて、新しい依頼で条件を確認してください。',
    arguments: '操作の内容', deny: '許可しない', allow: 'この操作を許可', close: '閉じる',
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
    requestedBy: 'Request source', gateway: 'Paired gateway',
    unavailable: 'The agreement terms or the other party’s profile could not be loaded. Signing is unavailable until these details are shown.',
    changed: 'The details changed while you were reviewing. Close this request and review a new one before signing.',
    arguments: 'Operation details', deny: 'Deny', allow: 'Allow this operation', close: 'Close',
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

type ApprovalView = { approval: PendingApproval; review?: Review; changed: boolean }

/**
 * Asks the person to confirm an operation an agent requested. Signing a contract decision reuses the manual
 * confirmation (terms and the other party's profile); if those cannot be read, there is no allow button.
 */
export function McpConfirmation({ approval, review, lang }: {
  approval?: PendingApproval; review?: Review; lang: Lang
}) {
  const copy = translations[lang]
  const t = messages[lang]
  const last = useRef<ApprovalView>()
  if (approval) {
    const previous = last.current
    const first = previous?.approval !== approval
    last.current = {
      approval, review,
      changed: !first && (previous.changed || (!!previous.review && previous.review.fingerprint !== review?.fingerprint)),
    }
  }
  const shown = last.current
  const request = shown?.approval.request
  const deny = () => approval?.finish(false)
  const target = request && reviewTarget(request.name, request.arguments)
  const details = request && <details open>
    <summary>{copy.arguments}</summary>
    <pre class="mcp-arguments" tabIndex={0}>{JSON.stringify(request.arguments, null, 2)}</pre>
  </details>
  const origin = request && <section class="mcp-origin" aria-label={copy.requestedBy}>
    <p><strong>{copy.requestedBy}</strong> {copy.gateway} <code>{shown.approval.gateway}</code></p>
    {shown.changed && <p class="error" role="alert">{copy.changed}</p>}
  </section>

  if (target && shown?.review) {
    const current = shown.review
    const missingRoom = target.choice === 'accept' && !current.roomReady
    const disabled = missingRoom || shown.changed
    return <AgreementConfirmation open={!!approval} kind={target.choice} offer={current.offer} did={current.consumer}
      profiles={current.profiles} t={t} showFullDid
      context={<>{origin}{missingRoom && <p class="error" role="alert">{t.missingRoom}</p>}</>}
      disabled={disabled} close={deny} confirm={() => {
        if (!disabled) approval?.finish(true, current.fingerprint)
      }} />
  }
  return <Dialog open={!!approval} title={copy.confirm} closeLabel={copy.close} onClose={deny}>
    {request && <>
      <div class="ob-body">
        <h2 class="ob-step-head"><AlertTriangle size={21} aria-hidden="true" />{copy.confirm}</h2>
        <p>{copy.confirmHelp}</p>
        {origin}
        <strong>{title(lang, request.name, request.definition.title)}</strong>
        {target && <p class="error" role="alert">{copy.unavailable}</p>}
        {details}
      </div>
      <footer class="ob-footer mcp-confirm-actions">
        <div class="actions">
          <button type="button" onClick={deny} autoFocus>{copy.deny}</button>
          {!target && <button type="button" class="primary" onClick={() => approval?.finish(true)}>{copy.allow}</button>}
        </div>
      </footer>
    </>}
  </Dialog>
}
