import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AgentState, AgentStore } from '../../src/lib/enforcement/agent'

/** Keeps the signed evidence and the usage counts in one owner-only file, replaced atomically on every change. */
export function fileStore(path: string): AgentStore {
  return {
    load() {
      if (!existsSync(path)) return undefined
      // An unreadable file stops the agent: starting empty would forget the cursors and count events twice.
      try { return JSON.parse(readFileSync(path, 'utf8')) as AgentState }
      catch { throw new Error('The agent state file cannot be read. Fix or move it, then start again.') }
    },
    save(state) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      const temporary = path + '.tmp'
      writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 })
      renameSync(temporary, path)
    },
  }
}
