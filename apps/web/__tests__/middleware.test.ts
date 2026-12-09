import { describe, it, expect } from 'vitest'

function matchesMiddleware(pathname: string): boolean {
  // Mirrors the Next.js matcher.
  return !/^\/(login|knowledge-response(?:\/|$)|api\/system-health\/ready$|api\/ops-dashboard\/(?:manifest|events|view|oauth\/callback)$|api\/auth|api\/lead-intake\/calculator-submit|api\/pricing|api\/servicem8\/attachment|api\/servicem8\/job|q\/|_next\/static|_next\/image|(?:favicon-royalglass|servicem8-quote-link)\.png$|favicon\.ico)/.test(pathname)
}

describe('middleware route matching', () => {
  it('exempts only the bearer-protected readiness endpoint', () => {
    expect(matchesMiddleware('/api/system-health/ready')).toBe(false)
    expect(matchesMiddleware('/api/system-health/ready/private')).toBe(true)
    expect(matchesMiddleware('/admin/system-health')).toBe(true)
  })
  it('lets only the exact Ops Dashboard routes enforce their signed ServiceM8 access', () => {
    for (const route of ['manifest', 'events', 'view', 'oauth/callback']) {
      expect(matchesMiddleware(`/api/ops-dashboard/${route}`)).toBe(false)
      expect(matchesMiddleware(`/api/ops-dashboard/${route}/private`)).toBe(true)
    }
    expect(matchesMiddleware('/api/ops-dashboard/admin')).toBe(true)
    expect(matchesMiddleware('/api/ops-dashboard/oauth/start')).toBe(true)
    expect(matchesMiddleware('/api/ops-dashboarding/events')).toBe(true)
    expect(matchesMiddleware('/favicon-royalglass.png')).toBe(false)
    expect(matchesMiddleware('/favicon-royalglass.png/private')).toBe(true)
    expect(matchesMiddleware('/servicem8-quote-link.png')).toBe(false)
    expect(matchesMiddleware('/servicem8-quote-link.png/private')).toBe(true)
  })
  it('skips login page', () => {
    expect(matchesMiddleware('/login')).toBe(false)
  })

  it('allows the signed response-link page without login but protects similar paths', () => {
    expect(matchesMiddleware('/knowledge-response')).toBe(false)
    expect(matchesMiddleware('/knowledge-response/extra')).toBe(false)
    expect(matchesMiddleware('/knowledge-response-admin')).toBe(true)
  })

  it('skips NextAuth API routes', () => {
    expect(matchesMiddleware('/api/auth/callback/credentials')).toBe(false)
  })

  it('skips public calculator submit route', () => {
    expect(matchesMiddleware('/api/lead-intake/calculator-submit')).toBe(false)
  })

  it('skips public pricing route', () => {
    expect(matchesMiddleware('/api/pricing')).toBe(false)
  })

  it('skips the authenticated-by-token ServiceM8 job webhook route', () => {
    expect(matchesMiddleware('/api/servicem8/job')).toBe(false)
  })

  it('protects retired calculator import route', () => {
    expect(matchesMiddleware('/api/lead-intake/calculator-import')).toBe(true)
  })

  it('skips client quote pages', () => {
    expect(matchesMiddleware('/q/some-uuid-token')).toBe(false)
  })

  it('protects dashboard root', () => {
    expect(matchesMiddleware('/quote-tracker')).toBe(true)
  })

  it('protects nested dashboard routes', () => {
    expect(matchesMiddleware('/quote-tracker/abc-123')).toBe(true)
  })

  it('protects root path', () => {
    expect(matchesMiddleware('/')).toBe(true)
  })

  it('protects admin root', () => {
    expect(matchesMiddleware('/admin')).toBe(true)
  })

  it('protects nested admin routes', () => {
    expect(matchesMiddleware('/admin/users')).toBe(true)
  })
})
