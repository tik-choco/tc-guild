import type { Messages } from '../i18n'
import { contractOf } from '../lib/enforcement/contract'
import type { UsageState } from '../lib/enforcement/usage'
import type { AgentStatus, LocalRental } from '../lib/market'
import type { Lang } from '../lib/offers'

const stateLabel: Record<UsageState, 'usageActive' | 'usageEnded' | 'usageCancelled' | 'usageConflict'> = {
  active: 'usageActive', ended: 'usageEnded', cancelled: 'usageCancelled', conflict: 'usageConflict',
}

/** Term, daily limit and the provider's signed usage count. Without a report only the signed terms are shown. */
export function UsageStatus({ entry, incoming, agent, lang, t, cancel }: {
  entry: LocalRental; incoming: boolean; agent: AgentStatus; lang: Lang; t: Messages; cancel(id: string): void
}) {
  const contract = contractOf(entry.rental)
  if (!contract) return null
  const report = entry.usage?.report
  const times = (count: number) => count + t.usageTimes
  const finished = report?.state === 'ended' || report?.state === 'cancelled'
  return <section class="usage" aria-label={t.usage}>
    <h3>{t.usage}</h3>
    <dl class="usage-grid">
      <div><dt>{t.usagePeriod}</dt><dd>{new Date(contract.end).toLocaleString(lang)}</dd></div>
      <div><dt>{t.limit}</dt><dd>{times(contract.dailyLimit)}</dd></div>
      {report && <>
        <div><dt>{t.usageToday}</dt><dd>{(report.incomplete ? '≥ ' : '') + times(report.usedToday)}</dd></div>
        {report.remainingToday !== null && <div><dt>{t.usageRemaining}</dt><dd>{times(report.remainingToday)}</dd></div>}
        <div><dt>{t.usageTotal}</dt><dd>{(report.incomplete ? '≥ ' : '') + times(report.used)}</dd></div>
      </>}
    </dl>
    {report ? <>
      <p class={'usage-state ' + report.state}>{t[stateLabel[report.state]]}</p>
      {report.state === 'active' && !report.enforced && <p class="muted">{t.usageNotEnforced}</p>}
      {report.incomplete && <p class="muted" role="note">{t.usageIncomplete}</p>}
      <p class="muted">{t.usageDay.replace('{day}', report.day)} · {t.usageUpdated} {new Date(report.issuedAt).toLocaleString(lang)}</p>
    </> : incoming
      ? agent.state === 'off' && <p class="muted">{t.agentNotSet} <a href="#/settings/agent">{t.agentSetup}</a></p>
      : <p class="muted">{t.usageWaiting}</p>}
    {incoming && agent.state !== 'off' && !finished && <div class="actions">
      <button type="button" data-testid="cancel-agreement" onClick={() => { if (window.confirm(t.confirmCancel)) cancel(entry.rental.context.id) }}>
        {t.cancelAgreement}
      </button>
    </div>}
  </section>
}
