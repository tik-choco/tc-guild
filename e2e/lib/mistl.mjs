// Throwaway mistl daemons. The commands follow the verified procedure in poc/README.md.
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { model } from './mock-llm.mjs'

const binary = process.env.MISTL_BIN || 'mistl'
const secrets = new Set()

/** Room names and tokens must not reach test output. */
function redact(text) {
  let result = String(text)
  for (const secret of secrets) result = result.replaceAll(secret, '[redacted]')
  return result
}

export function secret(value) {
  secrets.add(value)
  return value
}

export const randomRoom = () => secret('e2e' + randomBytes(12).toString('hex'))

export async function retry(action, { timeout = 90_000, interval = 2_000 } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    try { return await action() }
    catch (error) {
      if (Date.now() >= deadline) throw error
      await sleep(interval)
    }
  }
}

/** Starts a daemon with its own state directory and instance, so the user's daemon is never touched. */
export async function startDaemon(instance) {
  const stateDir = await mkdtemp(join(tmpdir(), 'guild-e2e-'))
  const prefix = ['--state-dir', stateDir, '--instance', instance, '--no-tray']
  let log = ''
  let exited
  const child = spawn(binary, [...prefix, 'daemon', 'run'], { stdio: ['ignore', 'pipe', 'pipe'] })
  const collect = chunk => { log = (log + chunk).slice(-4000) }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  child.on('error', error => { exited = error.message })
  child.on('exit', code => { exited ??= 'exit code ' + code })

  const run = (...args) => new Promise((resolve, reject) => {
    execFile(binary, [...prefix, ...args], { timeout: 60_000 }, (error, stdout, stderr) => {
      // The original error carries the full command line, so only redacted text is rethrown.
      if (error) reject(new Error(redact(`mistl ${args.slice(0, 2).join(' ')} failed (${error.code}): ${stderr || stdout}`)))
      else resolve(stdout)
    })
  })

  async function stop() {
    await run('daemon', 'stop').catch(() => {})
    if (exited === undefined) {
      child.kill()
      await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(5_000)])
    }
    await rm(stateDir, { recursive: true, force: true })
  }

  try {
    await retry(() => run('network', 'on'), { timeout: 30_000, interval: 1_000 })
  } catch (error) {
    await stop()
    throw new Error(redact(`${error.message}\ndaemon ${instance}: ${exited ?? 'running'}\n${log}`), { cause: error })
  }
  return { run, stop }
}

/** Starts a daemon that serves the mock model in `room`. */
export async function startProvider(room, upstreamUrl) {
  const daemon = await startDaemon('A')
  try {
    await daemon.run('config', 'set', 'ai.providers', JSON.stringify([
      { id: 'mock', label: 'mock', base_url: upstreamUrl, api_key: '', enabled: true, models: [model] },
      { id: 'room', label: 'room', base_url: 'mist-network://' + room, api_key: '', enabled: true,
        provide: true, shared: [{ provider_id: 'mock', model }] },
    ]))
  } catch (error) {
    await daemon.stop()
    throw error
  }
  return daemon
}
