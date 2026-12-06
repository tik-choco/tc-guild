import type { ComponentChildren } from 'preact'
import type { Messages } from '../i18n'
import type { Offer } from '../lib/offers'
import type { ProfileDirectory } from '../lib/profiles'
import { Dialog } from './common'
import { PartyProfile } from './Profile'

export function OfferTerms({ offer, t }: { offer: Pick<Offer, 'models' | 'terms'>; t: Messages }) {
  return <div class="terms">
    <div>
      <h3>{t.models}</h3>
      <ul class="models">{offer.models.map(model => <li key={model.name}>
        <strong>{model.name}</strong>{model.description && <span>{model.description}</span>}
      </li>)}</ul>
    </div>
    <div>
      <h3>{t.terms}</h3>
      <p>{offer.terms.durationDays}{t.days} · {offer.terms.dailyLimit}{t.perDay}</p>
      {offer.terms.notes && <p class="preline">{offer.terms.notes}</p>}
    </div>
  </div>
}

/** `context` is extra information shown above the terms, such as which agent asked for the signature. */
export function AgreementConfirmation({ open, kind, offer, did, profiles, t, disabled, context, showFullDid, close, confirm }: {
  open: boolean; kind: 'request' | 'accept' | 'reject'; offer: Offer; did: string; profiles: Pick<ProfileDirectory, 'find' | 'rootFor'>
  t: Messages; disabled: boolean; context?: ComponentChildren; showFullDid?: boolean; close(): void; confirm(): void
}) {
  const requesting = kind === 'request'
  const title = requesting ? t.requestConfirm : kind === 'accept' ? t.approveConfirm : t.rejectConfirm
  const help = requesting ? t.requestHelp : kind === 'accept' ? t.approveHelp : t.rejectHelp
  const action = requesting ? t.signRequest : kind === 'accept' ? t.approve : t.confirmReject
  return <Dialog open={open} title={title} closeLabel={t.close} onClose={close}>
    <div class="ob-body agreement-confirmation">
      <h2>{title}</h2>
      <p>{help}</p>
      {context}
      <h3>{offer.title}</h3>
      <PartyProfile did={did} label={requesting ? t.provider : t.consumer} profiles={profiles}
        fallbackName={requesting ? offer.providerName : undefined} showFullDid={showFullDid} t={t} />
      <OfferTerms offer={offer} t={t} />
    </div>
    <footer class="ob-footer confirmation-actions">
      <button type="button" onClick={close}>{t.cancel}</button>
      <button type="button" class="primary" data-testid="confirm-agreement-action" disabled={disabled} onClick={confirm}>{action}</button>
    </footer>
  </Dialog>
}
