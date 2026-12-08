import { eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { pricingConfigVersions } from '@rgtools/db/schema-leads'

export async function readPublishedPricing() {
  const [activePricing] = await db.select({ config: pricingConfigVersions.config })
    .from(pricingConfigVersions)
    .where(eq(pricingConfigVersions.isActive, true))
    .limit(1)
  return activePricing
}
