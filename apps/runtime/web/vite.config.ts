import { resolve } from 'node:path'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  root: resolve(__dirname),
  plugins: [vue()],
  build: { outDir: resolve(__dirname, '../dist/web'), emptyOutDir: true },
  server: { port: 5174 },
})
