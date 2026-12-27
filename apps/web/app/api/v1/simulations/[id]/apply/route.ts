// POST /api/v1/simulations/{id}/apply — engage la sélection prévisualisée (MES-015).
// Droit minimal : aps.apply. Transaction unique (REQ-GANTT-005).

import { appliquerSimulation, enTransaction, lireSimulation } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { construireContexteAvecPool } from '@/lib/contexte'
import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

const HORIZON_S = 30 * 24 * 3600

export async function POST(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }

  const { id: simulationId } = await params
  const pool = getPool()

  const cleIdempotence = req.headers.get('idempotency-key')
  if (!cleIdempotence) {
    return problemDetail('PRECONDITION_REQUIRED', 'en-tête Idempotency-Key requis', correlationId)
  }

  let corps: unknown
  try {
    corps = await req.json()
  } catch {
    return problemDetail('INVALID_CONTENT', 'corps JSON invalide', correlationId)
  }

  const c = corps as Record<string, unknown>
  if (!Array.isArray(c.workOrderIds) || typeof c.previewToken !== 'string' || typeof c.reason !== 'string') {
    return problemDetail('INVALID_CONTENT', 'workOrderIds, previewToken et reason requis', correlationId)
  }

  try {
    const simulation = await enTransaction(pool, client => lireSimulation(client, simulationId))
    if (!simulation) {
      return problemDetail('NOT_FOUND', `simulation ${simulationId} introuvable`, correlationId)
    }

    const origineUtcMs = Date.now()
    const ctx = await construireContexteAvecPool(pool, simulation.sectionId, origineUtcMs, HORIZON_S)
    if (!ctx) {
      return problemDetail('NOT_FOUND', 'section introuvable', correlationId)
    }

    const resultat = await appliquerSimulation(pool, {
      simulationId,
      acteurId: session.userId,
      correlationId,
      cleIdempotence,
      workOrderIds: c.workOrderIds as string[],
      previewToken: c.previewToken,
      motif: c.reason,
      contexte: ctx.contexte,
    })

    return NextResponse.json({
      schemaVersion: 1,
      planVersion: resultat.version,
      appliedWorkOrderIds: resultat.appliedWorkOrderIds,
      correlationId: resultat.correlationId,
      rejoue: resultat.rejoue,
    })
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
