import { verifySession } from '@mespa/application'
import { validerSessionAuth, type SessionPurpose } from '@mespa/persistence'
import type { NextRequest } from 'next/server'

import { getPool } from './db'
import { secretSession } from './config-session'

export { dureeVieSessionSecondes, secretSession, validerConfigurationSession } from './config-session'

export const COOKIE_SESSION = 'mespa_session'
export const COOKIE_MFA_PENDING = 'mespa_mfa_pending'

export interface SessionCourante {
  userId: string
  sessionId: string
  expiresAt: Date
}

interface ValidationSession {
  token: string
  userId: string
  sessionId: string
  purpose: SessionPurpose
  at: Date
}

type ValidateurSession = (input: ValidationSession) => Promise<boolean>

async function validerSessionDefaut(input: ValidationSession): Promise<boolean> {
  return validerSessionAuth(getPool(), input)
}

async function lireSessionPurpose(
  req: NextRequest,
  purpose: SessionPurpose,
  cookieName: string,
  validateur: ValidateurSession = validerSessionDefaut,
): Promise<SessionCourante | null> {
  const secret = secretSession()
  const token = req.cookies.get(cookieName)?.value
  if (!token) return null
  const payload = verifySession(token, secret, Date.now())
  if (!payload?.sid || payload.purpose !== purpose) return null
  const valid = await validateur({
    token,
    userId: payload.sub,
    sessionId: payload.sid,
    purpose,
    at: new Date(),
  })
  if (!valid) return null
  return { userId: payload.sub, sessionId: payload.sid, expiresAt: new Date(payload.exp * 1000) }
}

export async function lireSession(
  req: NextRequest,
  validateur?: ValidateurSession,
): Promise<SessionCourante | null> {
  return lireSessionPurpose(req, 'session', COOKIE_SESSION, validateur)
}

export async function lireSessionEnrollment(
  req: NextRequest,
  validateur?: ValidateurSession,
): Promise<SessionCourante | null> {
  return lireSessionPurpose(req, 'mfa-pending', COOKIE_MFA_PENDING, validateur)
}
