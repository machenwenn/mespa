import { SimulationPreview, SimulationPreviewResponse } from '@mespa/contracts'
import { previsualiserApplicationSimulation } from '@mespa/persistence'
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

const TAILLE_MAX_CORPS = 64 * 1024

export async function POST(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  if (!estCsrfValide(req)) {
    return problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId)
  }
  const { id: simulationId } = await params
  const contentLength = Number(req.headers.get('content-length') ?? 0)
  if (contentLength > TAILLE_MAX_CORPS) return problemDetail('INVALID_CONTENT', 'corps de requête trop volumineux', correlationId)
  let corps: unknown
  try {
    corps = await req.json()
  } catch {
    return problemDetail('INVALID_CONTENT', 'corps JSON invalide', correlationId)
  }
  if (JSON.stringify(corps).length > TAILLE_MAX_CORPS) {
    return problemDetail('INVALID_CONTENT', 'corps de requête trop volumineux', correlationId)
  }
  const commande = SimulationPreview.safeParse(corps)
  if (!commande.success) {
    return problemDetail('INVALID_CONTENT', 'seuls schemaVersion et workOrderIds sont acceptés', correlationId)
  }
  try {
    const resultat = await previsualiserApplicationSimulation(getPool(), {
      simulationId,
      acteurId: session.userId,
      correlationId,
      workOrderIds: commande.data.workOrderIds,
    }, optionsHorlogeRecette())
    return NextResponse.json(SimulationPreviewResponse.parse({
      schemaVersion: 1,
      previewToken: resultat.previewToken,
      workOrderIds: resultat.workOrderIds,
      planVersion: resultat.planVersion,
      expectedVersion: resultat.expectedVersion,
      expiresAt: resultat.expiresAt,
      modifications: resultat.modifications,
      differences: resultat.differences,
      exclusions: resultat.exclusions,
      segments: resultat.segments,
      indicators: resultat.indicators,
      neighborEffects: resultat.neighborEffects,
      correlationId,
    }))
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
