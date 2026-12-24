import type { Plugin } from 'vite'

const policy = [
  // Both WASM engines (mistlib and the MCP pairing) need 'wasm-unsafe-eval'. JavaScript eval stays blocked.
  "script-src 'self' 'wasm-unsafe-eval'",
  "object-src 'none'",
  "base-uri 'none'",
  // mistlib hashes storage blocks in a blob worker.
  'worker-src blob:',
].join('; ')

/** Adds the policy as a meta element, because a static host may not let us set response headers. Not used by the dev server. */
export function contentSecurityPolicy(): Plugin {
  return {
    name: 'tc-guild:csp',
    apply: 'build',
    transformIndexHtml: () => [{
      tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend',
    }],
  }
}
