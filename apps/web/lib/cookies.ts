import type { NextResponse } from 'next/server'

import { COOKIE_CSRF } from './csrf'
import { COOKIE_MFA_PENDING, COOKIE_SESSION } from './session'

const BASE = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict' as const,
  path: '/',
}

export function poserCookie(reponse: NextResponse, nom: string, valeur: string, maxAge: number): void {
  reponse.cookies.set({ ...BASE, name: nom, value: valeur, maxAge })
}

export function poserCookieSession(reponse: NextResponse, token: string, maxAge: number): void {
  poserCookie(reponse, COOKIE_SESSION, token, maxAge)
}

export function poserCookieMfaPending(reponse: NextResponse, token: string): void {
  poserCookie(reponse, COOKIE_MFA_PENDING, token, 600)
}

export function poserCookieCsrf(reponse: NextResponse, token: string): void {
  poserCookie(reponse, COOKIE_CSRF, token, 28_800)
}

export function effacerCookiesAuth(reponse: NextResponse): void {
  reponse.cookies.set({ ...BASE, name: COOKIE_SESSION, value: '', maxAge: 0 })
  reponse.cookies.set({ ...BASE, name: COOKIE_MFA_PENDING, value: '', maxAge: 0 })
}
