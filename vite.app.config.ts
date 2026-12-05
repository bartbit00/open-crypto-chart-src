/// <reference types="vite/client" />

import { defineConfig } from 'vite'
import solidPlugin from 'vite-plugin-solid'

export default defineConfig({
  plugins: [solidPlugin()],
  base: './',
  server: {
    port: 5173,
    open: false
  },
  build: {
    outDir: 'dist-app',
    emptyOutDir: true,
    cssTarget: 'chrome61',
    sourcemap: false
  }
})
