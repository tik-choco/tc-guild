import { useEffect, useRef, useState } from 'preact/hooks'
import { fromMistseed } from '@tik-choco/mistlib-mcp/mistseed'
import * as node from '@tik-choco/mistseed/node'
import type { ConfirmRequest, Provider, ProviderStatus } from '@tik-choco/mistlib-mcp'
import { namespace, registerGuildTools } from './tools'
import type { guildTools } from './tools'

export type PendingApproval = { request: ConfirmRequest; finish(allowed: boolean): void }

export function useAgentTools(tools: ReturnType<typeof guildTools> | undefined, enabled: boolean, writesEnabled: boolean) {
  const [provider, setProvider] = useState<Provider>()
  const [status, setStatus] = useState<ProviderStatus>({ state: 'unpaired' })
  const [approval, setApproval] = useState<PendingApproval>()
  const pending = useRef<PendingApproval>()
  const stopping = useRef(Promise.resolve())
  const canWrite = useRef(false)
  canWrite.current = enabled && writesEnabled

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
            const abort = () => finish(false)
            function finish(allowed: boolean) {
              if (pending.current?.finish !== finish) return
              pending.current = undefined
              signal.removeEventListener('abort', abort)
              setApproval(undefined)
              resolve(allowed && active && canWrite.current && !signal.aborted)
            }
            pending.current = { request, finish }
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
