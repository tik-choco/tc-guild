import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ command, mode }) => {
  const { VITE_BASE_PATH, FTPS_BASE_PATH } = loadEnv(mode, '.', ['VITE_BASE_PATH', 'FTPS_BASE_PATH'])
  return {
    base: VITE_BASE_PATH || (command === 'build' ? FTPS_BASE_PATH : undefined) || './',
    optimizeDeps: { exclude: ['@tik-choco/mistlib', '@tik-choco/mistlib-web'] },
  }
})
