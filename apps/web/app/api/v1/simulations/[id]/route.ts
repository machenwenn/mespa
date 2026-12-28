// GET /api/v1/simulations/{id} — résultat, progression et explications (MES-015).
// Droit minimal : aps.read.

import { controlerDroit, enTransaction, lireResultatSimulation, lireSimulation } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

export async function GET(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }

  const { id: simulationId } = await params
  const pool = getPool()

  try {
    const simulation = await enTransaction(pool, async client => {
      const sim = await lireSimulation(client, simulationId)
      if (!sim) throw new Error('NOT_FOUND')
      await controlerDroit(client, session.userId, 'aps.read', sim.sectionId)
      return sim
    })

    const resultat = await enTransaction(pool, client => lireResultatSimulation(client, simulationId))

    return NextResponse.json({
      schemaVersion: 1,
      simulationId: simulation.id,
      sectionId: simulation.sectionId,
      cycle: simulation.cycle,
      label: simulation.label,
      parentSimulationId: simulation.parentSimulationId,
      createdAt: simulation.createdAt.toISOString(),
      updatedAt: simulation.updatedAt.toISOString(),
      resultat: resultat
        ? {
            solverStatus: resultat.solverStatus,
            payload: resultat.payload,
            createdAt: resultat.createdAt.toISOString(),
          }
        : null,
      correlationId,
    })
  } catch (erreur) {
    if (erreur instanceof Error && erreur.message === 'NOT_FOUND') {
      return problemDetail('NOT_FOUND', `simulation ${simulationId} introuvable`, correlationId)
    }
    return erreurVersProblem(erreur, correlationId)
  }
}
