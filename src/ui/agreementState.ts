import type { LocalRental } from '../lib/market'

type AgreementState = Pick<LocalRental, 'roomId' | 'sent'> & { rental: Pick<LocalRental['rental'], 'context' | 'status'> }
type StepLabel = 'requestCreated' | 'sendRequest' | 'requestSent' | 'providerApproval' | 'pending' | 'approved' | 'rejected'
  | 'formAgreement' | 'formed' | 'receiveConnection' | 'roomReceived' | 'sendConnection' | 'roomSent'
type Step = {
  label: StepLabel
  state: 'done' | 'current' | 'waiting' | 'stopped'
  hint?: 'sendWhenOnline' | 'roomWaiting' | 'sendRoomWhenOnline'
}

export function agreementSteps({ rental, sent, roomId }: AgreementState, incoming: boolean): Step[] {
  const { status } = rental
  const requestSent = sent || status !== 'pending'
  const formed = status === 'formed'
  const steps: Step[] = incoming ? [] : [
    { label: 'requestCreated', state: 'done' },
    requestSent ? { label: 'requestSent', state: 'done' }
      : { label: 'sendRequest', state: 'current', hint: 'sendWhenOnline' },
  ]
  if (status === 'rejected') return [...steps, { label: 'rejected', state: 'stopped' }]
  steps.push(
    formed ? { label: 'approved', state: 'done' }
      : { label: incoming ? 'pending' : 'providerApproval', state: incoming || requestSent ? 'current' : 'waiting' },
    formed ? { label: 'formed', state: 'done' } : { label: 'formAgreement', state: 'waiting' },
  )
  if (incoming) {
    steps.push(formed && sent ? { label: 'roomSent', state: 'done' }
      : { label: 'sendConnection', state: formed ? 'current' : 'waiting', hint: formed ? 'sendRoomWhenOnline' : undefined })
  } else {
    steps.push(formed && roomId ? { label: 'roomReceived', state: 'done' }
      : { label: 'receiveConnection', state: formed ? 'current' : 'waiting', hint: formed ? 'roomWaiting' : undefined })
  }
  return steps
}

export type AgreementMilestone = 'formed' | 'roomReceived'
type Milestones = ReadonlyMap<string, AgreementMilestone>

export function agreementActivity(entries: readonly AgreementState[], did: string) {
  const pending = new Set<string>()
  const milestones = new Map<string, AgreementMilestone>()
  for (const { rental, roomId } of entries) {
    const { context, status } = rental
    if (context.provider === did && status === 'pending') pending.add(context.id)
    if (context.consumerLeaf === did && status === 'formed') milestones.set(context.id, roomId ? 'roomReceived' : 'formed')
  }
  return { pending, milestones }
}

export function unreadAgreements(milestones: Milestones, seen: Milestones) {
  return [...milestones].filter(([id, state]) => !seen.has(id) || (state === 'roomReceived' && seen.get(id) === 'formed'))
}

type Activity = ReturnType<typeof agreementActivity>
export type AgreementNotice = 'newRequestNotice' | 'formedNotice' | 'roomNotice'

export function agreementNotices(previous: Activity, next: Activity): AgreementNotice[] {
  const notices = new Set<AgreementNotice>()
  if ([...next.pending].some(id => !previous.pending.has(id))) notices.add('newRequestNotice')
  for (const [, state] of unreadAgreements(next.milestones, previous.milestones)) {
    notices.add(state === 'formed' ? 'formedNotice' : 'roomNotice')
  }
  return [...notices]
}
