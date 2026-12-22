import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // Node는 package.json의 main(CJS)을 골라 named export가 비므로 앱 빌드와 같은 ESM 배포본을 쓴다
    alias: [{ find: /^klinecharts$/, replacement: 'klinecharts/dist/index.esm.js' }]
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts']
  }
})
