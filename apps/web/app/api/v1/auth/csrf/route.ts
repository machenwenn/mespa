import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { poserCookieCsrf } from '@/lib/cookies'
import { COOKIE_CSRF, nouveauTokenCsrf } from '@/lib/csrf'

export async function GET(req: NextRequest): Promise<NextResponse> {
  const token = req.cookies.get(COOKIE_CSRF)?.value ?? nouveauTokenCsrf()
  const response = NextResponse.json({ schemaVersion: 1, token }, { headers: { 'cache-control': 'no-store' } })
  poserCookieCsrf(response, token)
  return response
}
