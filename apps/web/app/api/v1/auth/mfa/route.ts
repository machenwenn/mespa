import { MfaEnrollment } from '@mespa/contracts'
import { creerSessionAuth, enrolerMfa, revoquerSessionAuth } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { effacerCookiesAuth, poserCookieSession } from '@/lib/cookies'
import { estCsrfValide } from '@/lib/csrf'
import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireCorpsJson } from '@/lib/json-body'
import { dureeVieSessionSecondes, lireSessionEnrollment, secretSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  if (!estCsrfValide(req)) return problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId)
  const pending = await lireSessionEnrollment(req)
  if (!pending) return problemDetail('UNAUTHENTICATED', 'enrôlement MFA absent ou expiré', correlationId)
  const lecture = await lireCorpsJson(req)
  if (!lecture.ok) return problemDetail('INVALID_CONTENT', lecture.detail, correlationId)
  const command = MfaEnrollment.safeParse(lecture.body)
  if (!command.success) return problemDetail('INVALID_CONTENT', 'code MFA invalide', correlationId)
  try {
    const pool = getPool()
    const user = await enrolerMfa(pool, { userId: pending.userId, code: command.data.code, correlationId })
    await revoquerSessionAuth(pool, {
      sessionId: pending.sessionId,
      userId: pending.userId,
      correlationId,
      action: 'auth.mfa',
    })
    const ttlSeconds = dureeVieSessionSecondes()
    const session = await creerSessionAuth(pool, {
      userId: pending.userId,
      secret: secretSession(),
      purpose: 'session',
      ttlSeconds,
    })
    const response = NextResponse.json({
      schemaVersion: 1,
      status: 'AUTHENTICATED',
      user,
      expiresAt: session.expiresAt.toISOString(),
      correlationId,
    }, { headers: { 'cache-control': 'no-store' } })
    effacerCookiesAuth(response)
    poserCookieSession(response, session.token, ttlSeconds)
    return response
  } catch (error) {
    return erreurVersProblem(error, correlationId)
  }
}
