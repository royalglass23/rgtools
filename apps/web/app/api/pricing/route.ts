import { readPublishedPricing } from '@/modules/lead-intake/calculator/published-pricing'

export async function GET() {
  let activePricing: { config: unknown } | undefined

  try {
    activePricing = await readPublishedPricing()
  } catch {
    return new Response(null, { status: 503 })
  }

  if (!activePricing) {
    return new Response(null, { status: 503 })
  }

  return Response.json(activePricing.config, {
    headers: {
      'Cache-Control': 'public, max-age=300',
    },
  })
}
