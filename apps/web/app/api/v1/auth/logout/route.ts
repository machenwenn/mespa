import { LogoutLocal } from '@mespa/contracts'
import { revoquerSessionAuth } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { effacerCookiesAuth } from '@/lib/cookies'
import { estCsrfValide } from '@/lib/csrf'
import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireCorpsJson } from '@/lib/json-body'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  if (!estCsrfValide(req)) return problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId)
  const lecture = await lireCorpsJson(req)
  if (!lecture.ok) return problemDetail('INVALID_CONTENT', lecture.detail, correlationId)
  const command = LogoutLocal.safeParse(lecture.body)
  if (!command.success) return problemDetail('INVALID_CONTENT', 'contrat de déconnexion invalide', correlationId)
  try {
    const session = await lireSession(req)
    if (session) {
      await revoquerSessionAuth(getPool(), {
        sessionId: session.sessionId,
        userId: session.userId,
        correlationId,
      })
    }
    const response = NextResponse.json({ schemaVersion: 1, status: 'LOGGED_OUT', correlationId })
    effacerCookiesAuth(response)
    return response
  } catch (error) {
    return erreurVersProblem(error, correlationId)
  }
}
