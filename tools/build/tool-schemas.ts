import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { canonicalJson } from '@tik-choco/mistlib-mcp/wire'
import type { JsonObject } from '@tik-choco/mistlib-mcp/wire'
import { normalizePath, runnerImport } from 'vite'
import type { Plugin } from 'vite'

type Tools = typeof import('../../src/lib/agent-tools/tools')

/** Loaded during the build, so that the Vite config itself does not depend on the application source. */
async function toolSchemas() {
  const { module } = await runnerImport<Tools>(join(import.meta.dirname, '../../src/lib/agent-tools/tools.ts'))
  // Only the definitions are read here. No handler runs, so nothing touches the source.
  return module.guildTools({} as Parameters<Tools['guildTools']>[0]).map(tool => tool.definition.inputSchema)
}

/**
 * mistlib-mcp compiles tool schemas with Ajv, which uses `new Function` and is blocked by the policy in csp.ts.
 * It has no way to inject validators, so the build replaces its schema module with validators generated here.
 */
export function precompileToolSchemas(): Plugin {
  const mcpDir = dirname(createRequire(import.meta.url).resolve('@tik-choco/mistlib-mcp/mcp'))
  const serverId = normalizePath(join(mcpDir, 'server.js'))
  const schemaFile = join(mcpDir, 'schema.js')
  // Placed next to the replaced module so that the generated requires resolve to the SDK's own Ajv.
  const generatedId = normalizePath(join(mcpDir, 'schema.generated.cjs'))

  return {
    name: 'tc-guild:tool-schemas',
    apply: 'build',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === './schema.js' && importer === serverId) return generatedId
    },
    async load(id) {
      if (id !== generatedId) return
      const sdkRequire = createRequire(schemaFile)
      const { Ajv2020 } = sdkRequire('ajv/dist/2020.js')
      const { default: standaloneCode } = sdkRequire('ajv/dist/standalone/index.js')
      const { compileSchema } = await import(pathToFileURL(schemaFile).href)
      // Same options as the SDK's schema.js.
      const ajv = new Ajv2020({
        strict: true, validateFormats: false, allErrors: false, addUsedSchema: false, code: { source: true },
      })
      const names = new Map((await toolSchemas()).map((schema, index) => [canonicalJson(schema as JsonObject), { schema, name: 'schema' + index }]))
      for (const { schema, name } of names.values()) {
        compileSchema(schema) // Keeps the SDK's own schema restrictions, checked at build time.
        ajv.addSchema(schema, name)
      }
      return `${standaloneCode(ajv)}
const { canonicalJson } = require('../wire/json.js')
const validators = new Map([${[...names].map(([json, { name }]) => `[${JSON.stringify(json)}, exports.${name}]`).join(',\n')}])
exports.compileSchema = schema => {
  const validate = validators.get(canonicalJson(schema))
  if (!validate) throw new TypeError('No precompiled validator for this tool schema')
  return validate
}`
    },
  }
}
