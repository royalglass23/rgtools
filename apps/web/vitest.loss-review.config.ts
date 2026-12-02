import path from 'node:path'
import { defineConfig } from 'vitest/config'

// This suite is run only by the owned-loopback fixture. Do not load .env.local.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/loss-review.test.ts', 'tests/integration/board6-publication.test.ts'],
    setupFiles: [],
    testTimeout: 15000,
    hookTimeout: 30000,
  },
  resolve: {
    alias: [
      { find: '@rgtools/db/schema-loss-review', replacement: path.resolve(__dirname, '../../packages/db/src/schema-loss-review.ts') },
      { find: '@rgtools/db/schema', replacement: path.resolve(__dirname, '../../packages/db/src/schema.ts') },
      { find: '@rgtools/db', replacement: path.resolve(__dirname, '../../packages/db/src/index.ts') },
      { find: '@', replacement: path.resolve(__dirname, '.') },
    ],
  },
})
