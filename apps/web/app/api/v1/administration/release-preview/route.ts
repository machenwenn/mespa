import { ReleasePreviewQuery } from '@mespa/contracts'
import { previsualiserLiberationOFAdmin } from '@mespa/persistence'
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
  const query = ReleasePreviewQuery.safeParse(lecture.body)
  if (!query.success) return problemDetail('INVALID_CONTENT', 'prévisualisation de libération invalide', correlationId)
  try {
    const result = await previsualiserLiberationOFAdmin(getPool(), {
      acteurId: session.userId,
      workOrderId: query.data.workOrderId,
    })
    return NextResponse.json({ schemaVersion: 1, result, correlationId })
  } catch (error) {
    return erreurVersProblem(error, correlationId)
  }
}
