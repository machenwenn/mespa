import { verifySession } from '@mespa/application'
import { validerSessionAuth } from '@mespa/persistence'
import { cookies } from 'next/headers'

import { getPool } from './db'
import { COOKIE_SESSION, secretSession, type SessionCourante } from './session'

export async function lireSessionServeur(): Promise<SessionCourante | null> {
  const store = await cookies()
  const token = store.get(COOKIE_SESSION)?.value
  if (!token) {
    secretSession()
    return null
  }
  const payload = verifySession(token, secretSession(), Date.now())
  if (!payload?.sid || payload.purpose !== 'session') return null
  const valid = await validerSessionAuth(getPool(), {
    token,
    userId: payload.sub,
    sessionId: payload.sid,
    purpose: 'session',
  })
  if (!valid) return null
  return { userId: payload.sub, sessionId: payload.sid, expiresAt: new Date(payload.exp * 1000) }
}
