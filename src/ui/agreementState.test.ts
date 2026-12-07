import { describe, expect, it } from 'vitest'
import { agreementActivity, agreementNotices, agreementSteps, unreadAgreements } from './agreementState'

const me = 'me'
const peer = 'peer'

function entry(id: string, status: 'pending' | 'formed' | 'rejected', options: { incoming?: boolean; sent?: boolean; roomId?: string } = {}) {
  const { incoming, ...state } = options
  return {
    rental: {
      context: { id, provider: incoming ? me : peer, consumer: incoming ? peer : me, consumerLeaf: incoming ? peer : me }, status,
    },
    ...state,
  }
}

describe('agreement progress', () => {
  it('waits for the provider before handing off the request', () => {
    const pending = entry('request', 'pending')
    expect(agreementSteps(pending, false)).toEqual([
      { label: 'requestCreated', state: 'done' },
      { label: 'sendRequest', state: 'current', hint: 'sendWhenOnline' },
      { label: 'providerApproval', state: 'waiting' },
      { label: 'formAgreement', state: 'waiting' },
      { label: 'receiveConnection', state: 'waiting' },
    ])
    expect(agreementSteps({ ...pending, sent: true }, false).slice(1, 3)).toEqual([
      { label: 'requestSent', state: 'done' }, { label: 'providerApproval', state: 'current' },
    ])
  })

  it('infers previous steps from a formed agreement and waits separately for the room', () => {
    const formed = entry('request', 'formed')
    expect(agreementSteps(formed, false)).toEqual([
      { label: 'requestCreated', state: 'done' }, { label: 'requestSent', state: 'done' },
      { label: 'approved', state: 'done' }, { label: 'formed', state: 'done' },
      { label: 'receiveConnection', state: 'current', hint: 'roomWaiting' },
    ])
    expect(agreementSteps({ ...formed, roomId: 'room' }, false).at(-1)).toEqual({ label: 'roomReceived', state: 'done' })
  })

  it('shows a provider the approval and transport handoff, independently of the locally held room', () => {
    expect(agreementSteps(entry('request', 'pending', { incoming: true }), true)[0]).toEqual({ label: 'pending', state: 'current' })
    const formed = entry('request', 'formed', { incoming: true, roomId: 'room' })
    expect(agreementSteps(formed, true)).toEqual([
      { label: 'approved', state: 'done' }, { label: 'formed', state: 'done' },
      { label: 'sendConnection', state: 'current', hint: 'sendRoomWhenOnline' },
    ])
    expect(agreementSteps({ ...formed, sent: true }, true).at(-1)).toEqual({ label: 'roomSent', state: 'done' })
  })

  it('ends the flow at rejection for both parties', () => {
    const rejected = entry('request', 'rejected')
    expect(agreementSteps(rejected, false)).toEqual([
      { label: 'requestCreated', state: 'done' }, { label: 'requestSent', state: 'done' }, { label: 'rejected', state: 'stopped' },
    ])
    expect(agreementSteps(rejected, true)).toEqual([{ label: 'rejected', state: 'stopped' }])
  })
})

describe('agreement badges and notices', () => {
  const incoming = { incoming: true }
  const received = { roomId: 'room' }

  it('counts only pending incoming requests and unseen consumer agreements', () => {
    const activity = agreementActivity([
      entry('in-1', 'pending', incoming), entry('in-2', 'pending', incoming),
      entry('in-3', 'formed', { ...incoming, ...received }), entry('in-4', 'rejected', incoming),
      entry('out-1', 'pending'), entry('out-2', 'formed'), entry('out-3', 'formed', received),
      entry('out-4', 'rejected'), entry('out-5', 'formed', received),
    ], me)
    expect(activity.pending.size).toBe(2)
    const seen = new Map([['out-2', 'formed'], ['out-3', 'formed'], ['out-5', 'roomReceived']] as const)
    expect(unreadAgreements(activity.milestones, seen)).toEqual([['out-3', 'roomReceived']])
    expect(unreadAgreements(activity.milestones, activity.milestones)).toHaveLength(0)
  })

  it('notifies once per new milestone and does not repeat for replayed snapshots', () => {
    const before = agreementActivity([entry('out', 'pending')], me)
    const formed = agreementActivity([entry('out', 'formed'), entry('in', 'pending', incoming)], me)
    const after = agreementActivity([entry('out', 'formed', received), entry('in', 'formed', incoming)], me)
    expect(agreementNotices(before, formed)).toEqual(['newRequestNotice', 'formedNotice'])
    expect(agreementNotices(formed, after)).toEqual(['roomNotice'])
    expect(after.pending.size).toBe(0)
    expect(agreementNotices(after, after)).toEqual([])
    expect(agreementNotices(before, after)).toEqual(['roomNotice'])
  })
})
