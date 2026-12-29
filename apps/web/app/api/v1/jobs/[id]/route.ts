import { JobView } from '@mespa/contracts'
import { lireJobScenario } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { dateRecette } from '@/lib/horloge-recette'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

export async function GET(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  const { id: jobId } = await params
  try {
    const job = await lireJobScenario(getPool(), {
      jobId,
      acteurId: session.userId,
      correlationId,
      now: dateRecette(),
    })
    return NextResponse.json(JobView.parse({ ...job, schemaVersion: 1, correlationId }))
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
