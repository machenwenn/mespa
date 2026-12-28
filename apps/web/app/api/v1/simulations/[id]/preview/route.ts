import { SimulationPreview } from '@mespa/contracts'
import {
  controlerDroit,
  enTransaction,
  lireSegmentsResultatSimulationDansTransaction,
  lireSimulation,
  previsualiserApplicationSimulation,
} from '@mespa/persistence'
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
  let corps: unknown
  try {
    corps = await req.json()
  } catch {
    return problemDetail('INVALID_CONTENT', 'corps JSON invalide', correlationId)
  }
  const commande = SimulationPreview.safeParse(corps)
  if (!commande.success) {
    return problemDetail('INVALID_CONTENT', 'seuls schemaVersion et workOrderIds sont acceptés', correlationId)
  }

  try {
    const simulation = await enTransaction(pool, async client => {
      const simulation = await lireSimulation(client, simulationId)
      if (!simulation) throw new Error('NOT_FOUND')
      await controlerDroit(client, session.userId, 'aps.read', simulation.sectionId)
      return simulation
    })
    const segmentsProposes = await enTransaction(pool, client =>
      lireSegmentsResultatSimulationDansTransaction(client, simulationId),
    )
    const resultat = await previsualiserApplicationSimulation(pool, {
      simulationId: simulation.id,
      acteurId: session.userId,
      correlationId,
      workOrderIds: commande.data.workOrderIds,
      segmentsProposes,
    })
    return NextResponse.json({
      schemaVersion: 1,
      previewToken: resultat.previewToken,
      workOrderIds: resultat.workOrderIds,
      planVersion: resultat.planVersion,
      modifications: resultat.modifications,
      exclusions: resultat.exclusions,
      segments: resultat.segments,
      correlationId,
    })
  } catch (erreur) {
    if (erreur instanceof Error && erreur.message === 'NOT_FOUND') {
      return problemDetail('NOT_FOUND', `simulation ${simulationId} introuvable`, correlationId)
    }
    return erreurVersProblem(erreur, correlationId)
  }
}
