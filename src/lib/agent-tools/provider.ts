import { useEffect, useRef, useState } from 'preact/hooks'
import { fromMistseed } from '@tik-choco/mistlib-mcp/mistseed'
import * as node from '@tik-choco/mistseed/node'
import type { ConfirmRequest, Provider, ProviderStatus } from '@tik-choco/mistlib-mcp'
import { reviewMatches, reviewTarget } from './review'
import type { ApprovalGate, Decision } from './review'
import { namespace, registerGuildTools } from './tools'
import type { guildTools } from './tools'

/** `seen` is the fingerprint of the review the person was looking at when they pressed allow. */
export type PendingApproval = { request: ConfirmRequest; gateway?: string; finish(allowed: boolean, seen?: string): void }
export type Reviews = { fingerprint(id: string, choice: Decision): string | undefined; gate: ApprovalGate }

export function useAgentTools(tools: ReturnType<typeof guildTools> | undefined, enabled: boolean, writesEnabled: boolean,
  reviews: Reviews) {
  const [provider, setProvider] = useState<Provider>()
  const [status, setStatus] = useState<ProviderStatus>({ state: 'unpaired' })
  const [approval, setApproval] = useState<PendingApproval>()
  const [, refresh] = useState(0)
  const pending = useRef<PendingApproval>()
  const stopping = useRef(Promise.resolve())
  const canWrite = useRef(false)
  const latestReviews = useRef(reviews)
  canWrite.current = enabled && writesEnabled
  latestReviews.current = reviews

  useEffect(() => {
    setProvider(undefined)
    setStatus({ state: 'unpaired' })
    if (!enabled || !tools) return
    let active = true
    let instance: Provider | undefined
    let stopStatus: (() => void) | undefined

    void stopping.current.then(async () => {
      try {
        const { createProvider } = await import('@tik-choco/mistlib-mcp')
        if (!active) return
        instance = createProvider({
          namespace, title: 'TC Guild', transport: fromMistseed(node),
          confirm: request => new Promise<boolean>(resolve => {
            const { signal } = request
            if (!active || !canWrite.current || pending.current || signal.aborted) { resolve(false); return }
            const target = reviewTarget(request.name, request.arguments)
            const abort = () => finish(false)
            function finish(allowed: boolean, seen?: string) {
              if (pending.current?.finish !== finish) return
              allowed = allowed && active && canWrite.current && !signal.aborted
              if (target && allowed) {
                // A signing request needs a readable review that still matches what the person looked at.
                const current = latestReviews.current.fingerprint(target.id, target.choice)
                if (current === undefined || !reviewMatches(current, seen)) { refresh(version => version + 1); return }
                latestReviews.current.gate.grant(signal, current)
              }
              pending.current = undefined
              signal.removeEventListener('abort', abort)
              setApproval(undefined)
              resolve(allowed)
            }
            pending.current = { request, gateway: instance?.status.fingerprint, finish }
            signal.addEventListener('abort', abort, { once: true })
            setApproval(pending.current)
          }),
        })
        registerGuildTools(instance, tools, writesEnabled)
        stopStatus = instance.onStatus(setStatus)
        setStatus(instance.status)
        setProvider(instance)
      } catch {
        if (!active) return
        stopping.current = instance?.dispose().catch(() => {}) ?? Promise.resolve()
        instance = undefined
        setStatus({ state: 'error' })
      }
    })

    return () => {
      active = false
      pending.current?.finish(false)
      stopStatus?.()
      if (instance) stopping.current = instance.dispose().catch(() => {})
    }
  }, [enabled, writesEnabled, tools])

  return { provider, status, approval }
}
