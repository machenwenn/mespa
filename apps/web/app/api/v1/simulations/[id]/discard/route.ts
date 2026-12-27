// POST /api/v1/simulations/{id}/discard — abandonne un brouillon (MES-015).
// Droit minimal : aps.discard. Aucune mutation des engagements.

import { controlerDroit, enTransaction, lireSimulation, transitionSimulation } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

export async function POST(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }

  const { id: simulationId } = await params
  const pool = getPool()

  try {
    const ok = await enTransaction(pool, async client => {
      const simulation = await lireSimulation(client, simulationId)
      if (!simulation) return false
      await controlerDroit(client, session.userId, 'aps.discard', simulation.sectionId)
      return transitionSimulation(client, simulationId, 'DISCARDED', ['DRAFT'])
    })

    if (!ok) {
      return problemDetail('CONFLICT', 'simulation introuvable ou déjà consommée', correlationId)
    }

    return NextResponse.json({ schemaVersion: 1, simulationId, cycle: 'DISCARDED', correlationId })
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
