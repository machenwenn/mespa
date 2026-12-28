import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { NextRequest } from 'next/server'

export const COOKIE_CSRF = 'mespa_csrf'
export const HEADER_CSRF = 'x-mespa-csrf'

export function nouveauTokenCsrf(): string {
  return randomBytes(32).toString('base64url')
}

function memeValeur(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function estCsrfValide(req: NextRequest): boolean {
  const origin = req.headers.get('origin')
  const cookie = req.cookies.get(COOKIE_CSRF)?.value
  const header = req.headers.get(HEADER_CSRF)
  if (!origin || !cookie || !header || !memeValeur(cookie, header)) return false
  try {
    return new URL(origin).host === req.nextUrl.host
  } catch {
    return false
  }
}
