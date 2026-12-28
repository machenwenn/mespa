import { creerSessionAuth } from '@mespa/persistence'
import type { Pool } from 'pg'

import { COOKIE_CSRF, HEADER_CSRF, nouveauTokenCsrf } from '../lib/csrf'

export const SESSION_SECRET = 'secret-de-test-mes-026-une-longueur-suffisante'

export async function cookieSession(pool: Pool, userId: string): Promise<string> {
  process.env.MESPA_SESSION_SECRET = SESSION_SECRET
  const session = await creerSessionAuth(pool, {
    userId,
    secret: SESSION_SECRET,
    purpose: 'session',
    ttlSeconds: 86_400,
  })
  return `mespa_session=${session.token}`
}

export function avecCsrf(cookie: string): Record<string, string> {
  const token = nouveauTokenCsrf()
  return {
    cookie: `${cookie}; ${COOKIE_CSRF}=${token}`,
    [HEADER_CSRF]: token,
    origin: 'http://mespa.invalid',
  }
}

export async function headersSession(
  pool: Pool,
  userId: string,
  init: HeadersInit = {},
): Promise<Headers> {
  const headers = new Headers(init)
  const protections = avecCsrf(await cookieSession(pool, userId))
  for (const [name, value] of Object.entries(protections)) headers.set(name, value)
  return headers
}
