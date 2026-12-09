import { auth } from '@/lib/auth'
import { NextResponse } from 'next/server'

export const proxy = auth((req) => {
  if (['/api/kanban/publish', '/api/kanban/loss-review-decisions'].includes(req.nextUrl.pathname)) return NextResponse.next()
  if (['/api/ops-dashboard/manifest', '/api/ops-dashboard/events', '/api/ops-dashboard/view', '/api/ops-dashboard/oauth/callback', '/favicon-royalglass.png', '/servicem8-quote-link.png'].includes(req.nextUrl.pathname)) return NextResponse.next()
  if (
    req.nextUrl.pathname === '/api/lead-intake/calculator-submit' ||
    req.nextUrl.pathname === '/api/pricing' ||
    req.nextUrl.pathname === '/api/system-health/ready' ||
    req.nextUrl.pathname === '/api/servicem8/attachment' ||
    req.nextUrl.pathname === '/api/servicem8/job'
    || req.nextUrl.pathname === '/knowledge-response'
  ) {
    return NextResponse.next()
  }

  if (!req.auth) {
    const loginUrl = new URL('/login', req.url)
    loginUrl.searchParams.set('callbackUrl', req.nextUrl.pathname)
    return NextResponse.redirect(loginUrl)
  }
})

export const config = {
  matcher: ['/((?!login|knowledge-response(?:/|$)|api/system-health/ready$|api/cron/quote-job-diary$|api/ops-dashboard/(?:manifest|events|view|oauth/callback)$|api/auth|api/lead-intake/calculator-submit|api/pricing|api/servicem8/attachment|api/servicem8/job|q/|_next/static|_next/image|(?:favicon-royalglass|servicem8-quote-link)[.]png$|favicon.ico).*)'],
}
