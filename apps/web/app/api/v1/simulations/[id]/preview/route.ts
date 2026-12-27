// POST /api/v1/simulations/{id}/preview — prévisualise une sélection d'OF (MES-015).
// Droit minimal : aps.read. Retourne un jeton lié aux versions (REQ-GANTT-005).

import { controlerDroit, enTransaction, lireSimulation, previsualiserApplicationSimulation } from '@mespa/persistence'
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

  let corps: unknown
  try {
    corps = await req.json()
  } catch {
    return problemDetail('INVALID_CONTENT', 'corps JSON invalide', correlationId)
  }

  const c = corps as Record<string, unknown>
  if (!Array.isArray(c.workOrderIds) || !Array.isArray(c.segmentsProposes)) {
    return problemDetail('INVALID_CONTENT', 'workOrderIds et segmentsProposes (tableaux) requis', correlationId)
  }

  try {
    // Retrouve la section de la simulation pour construire le contexte.
    const simulation = await enTransaction(pool, client => lireSimulation(client, simulationId))
    if (!simulation) {
      return problemDetail('NOT_FOUND', `simulation ${simulationId} introuvable`, correlationId)
    }

    await enTransaction(pool, async client => {
      await controlerDroit(client, session.userId, 'aps.read', simulation.sectionId)
    })

    const origineUtcMs = Date.now()
    const ctx = await construireContexteAvecPool(pool, simulation.sectionId, origineUtcMs, HORIZON_S)
    if (!ctx) {
      return problemDetail('NOT_FOUND', 'section introuvable', correlationId)
    }

    const resultat = await previsualiserApplicationSimulation(pool, {
      simulationId,
      acteurId: session.userId,
      correlationId,
      workOrderIds: c.workOrderIds as string[],
      segmentsProposes: (c.segmentsProposes as { operationId: string; slotId: string; startAt: string; endAt: string }[]).map(s => ({
        operationId: s.operationId,
        slotId: s.slotId,
        startAt: new Date(s.startAt),
        endAt: new Date(s.endAt),
      })),
      contexte: ctx.contexte,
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
    return erreurVersProblem(erreur, correlationId)
  }
}
