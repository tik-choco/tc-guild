// Provider agent: turns signed Guild agreements into mistl grants and counts the usage under them.
// Run `npm run agent:build`, then `npm run agent`. All settings come from the environment (see README).
import { readFileSync } from 'node:fs'
import { openAgent } from '../../src/lib/enforcement/agent'
import { createServiceApi } from '../../src/lib/enforcement/serviceApi'
import { readConfig } from './config'
import { createBridge } from './server'
import { fileStore } from './store'

const config = readConfig(process.env, path => readFileSync(path, 'utf8'))
const agent = await openAgent({
  providerDid: config.providerDid,
  service: createServiceApi({ baseUrl: config.serviceUrl, token: config.manageToken }),
  store: fileStore(config.statePath),
})

// The log carries codes only: no token, URL, Room ID or evidence.
async function tick() {
  for (const [name, task] of [['poll', agent.poll], ['reconcile', agent.reconcile]] as const) {
    try {
      const failures = await task()
      if (Array.isArray(failures) && failures.length) console.warn('agent', name, 'retrying:', failures.join(', '))
    } catch (error) { console.warn('agent', name, 'failed:', error instanceof Error ? error.message : 'error') }
  }
}

const timer = setInterval(() => { void tick() }, config.intervalMs)
void tick()
const bridge = createBridge({ agent, token: config.bridgeToken, origin: config.origin })
bridge.listen(config.port, '127.0.0.1', () => console.log('agent bridge on 127.0.0.1:' + config.port))
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => { clearInterval(timer); bridge.close(() => process.exit(0)) })
}
