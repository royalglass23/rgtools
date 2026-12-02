import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Fictional adapters only; do not load application environment files or global setup.
export default defineConfig({
  envDir: false,
  test: {
    environment: 'node', setupFiles: [],
    include: ['modules/ops-dashboard/__tests__/*.test.ts', 'modules/kanban/__tests__/bot-refresh.test.ts', '__tests__/middleware.test.ts'],
    testTimeout: 10000,
  },
  resolve: { alias: [
    { find: '@rgtools/db/schema-loss-review', replacement: path.resolve(__dirname, '../../packages/db/src/schema-loss-review.ts') },
    { find: '@rgtools/db/schema', replacement: path.resolve(__dirname, '../../packages/db/src/schema.ts') },
    { find: '@rgtools/db', replacement: path.resolve(__dirname, '../../packages/db/src/index.ts') },
    { find: '@', replacement: path.resolve(__dirname, '.') },
  ] },
})
