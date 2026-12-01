import { defineConfig } from 'drizzle-kit'
import { loadEnvConfig } from '@next/env'

loadEnvConfig(process.cwd())

export default defineConfig({
  schema: [
    './packages/db/src/schema.ts',
    './packages/db/src/schema-leads.ts',
    './packages/db/src/schema-ps-generator.ts',
    './packages/db/src/schema-quote-movement.ts',
    './packages/db/src/schema-workorders.ts',
    './packages/db/src/schema-loss-review.ts',
  ],
  out: './drizzle/migrations',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL! },
})
