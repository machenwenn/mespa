import { AdminCommand, IdempotencyKey } from '@mespa/contracts'
import { executerAdministration } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { estCsrfValide } from '@/lib/csrf'
import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireCorpsJson } from '@/lib/json-body'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  if (!estCsrfValide(req)) return problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId)
  const key = IdempotencyKey.safeParse(req.headers.get('idempotency-key'))
  if (!key.success) return problemDetail('PRECONDITION_REQUIRED', 'en-tête Idempotency-Key UUID requis', correlationId)
  const lecture = await lireCorpsJson(req)
  if (!lecture.ok) return problemDetail('INVALID_CONTENT', lecture.detail, correlationId)
  const command = AdminCommand.safeParse(lecture.body)
  if (!command.success) {
    return problemDetail('INVALID_CONTENT', 'commande d’administration invalide', correlationId, {
      issues: command.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })),
    })
  }
  try {
    const result = await executerAdministration(getPool(), {
      acteurId: session.userId,
      correlationId,
      cleIdempotence: key.data,
      reason: command.data.reason,
    }, command.data)
    return NextResponse.json({ schemaVersion: 1, result, correlationId })
  } catch (error) {
    return erreurVersProblem(error, correlationId)
  }
}
