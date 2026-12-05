/// <reference types="vite/client" />

import { defineConfig } from 'vite'
import solidPlugin from 'vite-plugin-solid'

export default defineConfig({
  plugins: [solidPlugin()],
  build: {
    outDir: 'dist-standalone',
    emptyOutDir: true,
    cssTarget: 'chrome61',
    assetsInlineLimit: 65536,
    sourcemap: false,
    rollupOptions: {
      output: {
        assetFileNames: (chunkInfo) => {
          if (chunkInfo.name?.endsWith('.css')) {
            return 'open-crypto-chart.css'
          }
          return 'assets/[name]-[hash][extname]'
        }
      }
    },
    lib: {
      entry: './src/index.ts',
      name: 'OpenCryptoChart',
      formats: ['umd'],
      fileName: () => 'open-crypto-chart.umd.js'
    }
  }
})
