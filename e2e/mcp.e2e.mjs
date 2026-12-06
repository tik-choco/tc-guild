// Calls TC Guild's read tools through an already paired mistl MCP gateway. Pairing is manual (e2e/README.md).
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { MCP_VERSION, publicToolName } from '@tik-choco/mistlib-mcp/wire'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// A JSON array such as ["program","arg"] that starts an MCP stdio server connected to the gateway.
const command = process.env.E2E_MCP_COMMAND
const tool = name => publicToolName('tc-guild', name)
const readTools = ['agreement.list', 'offer.get', 'offer.list', 'request.list']

if (!command) console.warn('SKIPPED (not run): MCP gateway suite. Set E2E_MCP_COMMAND, see e2e/README.md.')

describe.skipIf(!command)('mistl MCP gateway', () => {
  let child, failure, nextId = 0
  const pending = new Map()

  const write = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')

  function rpc(method, params) {
    if (failure) return Promise.reject(failure)
    const id = ++nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(method + ' timed out')), 30_000)
      pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value) },
        reject: error => { clearTimeout(timer); reject(error) },
      })
      write({ id, method, params })
    })
  }

  function fail(reason) {
    failure = new Error('MCP server ' + reason)
    for (const waiting of pending.values()) waiting.reject(failure)
    pending.clear()
  }

  async function call(name, args = {}) {
    const result = await rpc('tools/call', { name: tool(name), arguments: args })
    // Results are not printed: they describe the user's own offers and agreements.
    expect(/"(roomId|bundle|inlineBase64|apiKey)"\s*:/.test(JSON.stringify(result)), name + ' exposes private fields').toBe(false)
    return result
  }

  async function data(name, args) {
    const result = await call(name, args)
    expect(!!result.isError, name + ' returned an error').toBe(false)
    return result.structuredContent ?? JSON.parse(result.content[0].text)
  }

  beforeAll(async () => {
    const [program, ...args] = JSON.parse(command)
    child = spawn(program, args, { stdio: ['pipe', 'pipe', 'ignore'] })
    child.on('error', error => fail('could not start: ' + error.code))
    child.on('exit', code => fail('exited with code ' + code))
    child.stdin.on('error', () => {})
    createInterface({ input: child.stdout }).on('line', line => {
      let message
      try { message = JSON.parse(line) }
      catch { return }
      const waiting = pending.get(message.id)
      if (!waiting || message.method) return
      pending.delete(message.id)
      if (message.error) waiting.reject(new Error(message.error.message))
      else waiting.resolve(message.result)
    })
    await rpc('initialize', { protocolVersion: MCP_VERSION, capabilities: {}, clientInfo: { name: 'e2e', version: '1' } })
    write({ method: 'notifications/initialized' })
  })

  afterAll(() => { child?.kill() })

  it('publishes only the read tools while writes are off', async () => {
    const { tools } = await rpc('tools/list', {})
    expect(tools.map(entry => entry.name).filter(name => name.startsWith('tc-guild__')).sort()).toEqual(readTools.map(tool))
  })

  it('lists offers and reads one of them', async () => {
    const { offers } = await data('offer.list', { limit: 1 })
    expect(offers, 'publish an offer in Guild first').toHaveLength(1)
    const detail = await data('offer.get', { recordId: offers[0].recordId })
    expect(detail.recordId).toBe(offers[0].recordId)
    expect(detail.models.length).toBeGreaterThan(0)
  })

  it('lists incoming requests and own agreements', async () => {
    const { requests } = await data('request.list')
    expect(requests.length, 'send a request from a second browser profile first').toBeGreaterThan(0)
    expect(['pending', 'formed', 'rejected']).toContain(requests[0].status)
    expect(Array.isArray((await data('agreement.list')).agreements)).toBe(true)
  })

  it('reports an unknown offer as a tool error', async () => {
    expect((await call('offer.get', { recordId: 'missing' })).isError).toBe(true)
  })
})
