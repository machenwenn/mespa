import { IdempotencyKey, SimulationApply } from '@mespa/contracts'
import { appliquerSimulation, enTransaction, lireSimulation } from '@mespa/persistence'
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
  const cleIdempotence = IdempotencyKey.safeParse(req.headers.get('idempotency-key'))
  if (!cleIdempotence.success) {
    return problemDetail('PRECONDITION_REQUIRED', 'en-tête Idempotency-Key UUID requis', correlationId)
  }
  let corps: unknown
  try {
    corps = await req.json()
  } catch {
    return problemDetail('INVALID_CONTENT', 'corps JSON invalide', correlationId)
  }
  const commande = SimulationApply.safeParse(corps)
  if (!commande.success) {
    return problemDetail('INVALID_CONTENT', 'contrat d’application de simulation invalide', correlationId)
  }

  try {
    const simulation = await enTransaction(pool, async client => {
      const simulation = await lireSimulation(client, simulationId)
      if (!simulation) throw new Error('NOT_FOUND')
      return simulation
    })
    const resultat = await appliquerSimulation(pool, {
      simulationId: simulation.id,
      acteurId: session.userId,
      correlationId,
      cleIdempotence: cleIdempotence.data,
      workOrderIds: commande.data.workOrderIds,
      previewToken: commande.data.previewToken,
      motif: commande.data.reason,
    })
    return NextResponse.json({
      schemaVersion: 1,
      planVersion: resultat.version,
      appliedWorkOrderIds: resultat.appliedWorkOrderIds,
      correlationId: resultat.correlationId,
      rejoue: resultat.rejoue,
    })
  } catch (erreur) {
    if (erreur instanceof Error && erreur.message === 'NOT_FOUND') {
      return problemDetail('NOT_FOUND', `simulation ${simulationId} introuvable`, correlationId)
    }
    return erreurVersProblem(erreur, correlationId)
  }
}
