import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'vite'
import type { Plugin } from 'vite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { contentSecurityPolicy } from './csp'
import { precompileToolSchemas } from './tool-schemas'

const root = join(import.meta.dirname, '../..')
let work: string

beforeAll(async () => { work = await mkdtemp(join(tmpdir(), 'tc-guild-build-')) })
afterAll(() => rm(work, { recursive: true, force: true }))

// Registers every tool, then calls offer.get and offer.create with valid and invalid arguments.
const entry = `
import { prepareTool } from ${JSON.stringify(join(root, 'node_modules/@tik-choco/mistlib-mcp/dist/mcp/server.js'))}
import { guildTools } from ${JSON.stringify(join(root, 'src/lib/agent-tools/tools.ts'))}
const tools = new Map(guildTools({}).map(tool => [tool.name, prepareTool(tool.name, tool.definition, tool.handler)]))
const offer = { title: 't', description: 'd', models: [{ name: 'm', description: '' }],
  terms: { durationDays: 7, dailyLimit: 20, notes: '' }, tags: [], lang: 'en' }
const check = (name, args) => tools.get(name).validate(args)
console.log(JSON.stringify([
  tools.size,
  check('offer.get', { recordId: 'id' }), check('offer.get', {}), check('offer.get', { recordId: 'id', extra: 1 }),
  check('offer.create', offer), check('offer.create', { ...offer, terms: { ...offer.terms, durationDays: 0 } }),
  check('offer.create', { ...offer, models: [offer.models[0], offer.models[0]] }),
]))
`

/** Bundles the tools and runs them where, as under the policy, code cannot be generated from strings. */
async function runWithoutEval(name: string, plugins: Plugin[]) {
  const input = join(work, name + '-entry.js')
  await writeFile(input, entry)
  await build({
    configFile: false, root, logLevel: 'silent', plugins,
    build: {
      outDir: join(work, name), emptyOutDir: true, minify: false, target: 'node22',
      lib: { entry: input, formats: ['es'], fileName: () => 'out.mjs' },
      rollupOptions: { external: /^node:/ },
    },
  })
  const { stdout } = await promisify(execFile)(process.execPath,
    ['--disallow-code-generation-from-strings', join(work, name, 'out.mjs')])
  return JSON.parse(stdout)
}

it('validates tool input without generating code from strings', async () => {
  expect(await runWithoutEval('precompiled', [precompileToolSchemas()])).toEqual([8, true, false, false, true, false, false])
  // Without the plugin the same bundle must fail, otherwise this test proves nothing.
  await expect(runWithoutEval('plain', [])).rejects.toThrow(/Code generation from strings disallowed/)
}, 60_000)

it('puts the policy before every script of the built page', async () => {
  const outDir = join(work, 'page')
  await writeFile(join(work, 'index.html'),
    '<!doctype html><html><head><meta charset="UTF-8"></head><body><script type="module" src="./page.js"></script></body></html>')
  await writeFile(join(work, 'page.js'), 'document.title = "ok"')
  await build({ configFile: false, root: work, logLevel: 'silent', plugins: [contentSecurityPolicy()], build: { outDir } })
  const html = await readFile(join(outDir, 'index.html'), 'utf8')
  const policy = html.indexOf('http-equiv="Content-Security-Policy"')
  expect(policy).toBeGreaterThan(0)
  expect(policy).toBeLessThan(html.indexOf('<script'))
  // The policy has no hashes, so an inline script would be blocked in the real page.
  expect(await readFile(join(root, 'index.html'), 'utf8')).not.toMatch(/<script(?![^>]*\ssrc=)/)
})
