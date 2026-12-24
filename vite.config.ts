import { defineConfig, loadEnv } from 'vite'
import { contentSecurityPolicy } from './tools/build/csp.ts'
import { precompileToolSchemas } from './tools/build/tool-schemas.ts'

export default defineConfig(({ command, mode }) => {
  const { VITE_BASE_PATH, FTPS_BASE_PATH } = loadEnv(mode, '.', ['VITE_BASE_PATH', 'FTPS_BASE_PATH'])
  return {
    base: VITE_BASE_PATH || (command === 'build' ? FTPS_BASE_PATH : undefined) || './',
    plugins: [precompileToolSchemas(), contentSecurityPolicy()],
    optimizeDeps: { exclude: ['@tik-choco/mistlib', '@tik-choco/mistlib-web'] },
  }
})
