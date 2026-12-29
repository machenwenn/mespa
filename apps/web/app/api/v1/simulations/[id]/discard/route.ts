import { abandonnerSimulationEngagement } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'
import { estCsrfValide } from '@/lib/csrf'
import { optionsHorlogeRecette } from '@/lib/horloge-recette'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

export async function POST(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  if (!estCsrfValide(req)) {
    return problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId)
  }
  const { id: simulationId } = await params
  try {
    const resultat = await abandonnerSimulationEngagement(getPool(), {
      simulationId,
      acteurId: session.userId,
      correlationId,
      motif: 'Abandon explicite de la simulation par l’ordonnanceur',
    }, optionsHorlogeRecette())
    return NextResponse.json({ schemaVersion: 1, simulationId, cycle: resultat.cycle, correlationId })
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
