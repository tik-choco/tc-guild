import { defineConfig } from 'vite'

// Bundles the provider agent for Node. Packages stay external and load from node_modules at run time.
export default defineConfig({
  build: {
    ssr: 'tools/provider-agent/cli.ts',
    outDir: 'dist-agent',
    emptyOutDir: true,
    target: 'node22',
    rollupOptions: { output: { entryFileNames: 'provider-agent.mjs', format: 'es' } },
  },
})
