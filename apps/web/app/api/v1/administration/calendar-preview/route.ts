import { CalendarPreviewQuery } from '@mespa/contracts'
import { apercuJourAdmin } from '@mespa/persistence'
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
  const lecture = await lireCorpsJson(req)
  if (!lecture.ok) return problemDetail('INVALID_CONTENT', lecture.detail, correlationId)
  const query = CalendarPreviewQuery.safeParse(lecture.body)
  if (!query.success) return problemDetail('INVALID_CONTENT', 'aperçu de calendrier invalide', correlationId)
  try {
    const result = await apercuJourAdmin(getPool(), {
      acteurId: session.userId,
      sectionId: query.data.sectionId,
      resourceId: query.data.resourceId,
      poolId: query.data.poolId,
      date: query.data.date,
    })
    return NextResponse.json({ schemaVersion: 1, result, correlationId })
  } catch (error) {
    return erreurVersProblem(error, correlationId)
  }
}
