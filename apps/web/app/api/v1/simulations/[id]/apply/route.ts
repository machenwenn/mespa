import { IdempotencyKey, SimulationApply, SimulationApplyResponse } from '@mespa/contracts'
import { appliquerSimulation } from '@mespa/persistence'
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

function versionIfMatch(value: string): number | undefined {
  const match = /^"plan-(0|[1-9][0-9]*)"$/.exec(value)
  if (!match) return undefined
  const version = Number(match[1])
  return Number.isSafeInteger(version) ? version : undefined
}

export async function POST(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  if (!estCsrfValide(req)) {
    return problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId)
  }
  const { id: simulationId } = await params
  const cleIdempotence = IdempotencyKey.safeParse(req.headers.get('idempotency-key'))
  if (!cleIdempotence.success) {
    return problemDetail('PRECONDITION_REQUIRED', 'en-tête Idempotency-Key UUID requis', correlationId)
  }
  const ifMatch = req.headers.get('if-match')
  if (!ifMatch) return problemDetail('PRECONDITION_REQUIRED', 'en-tête If-Match requis', correlationId)
  const versionAttendue = versionIfMatch(ifMatch)
  if (versionAttendue === undefined) {
    return problemDetail('INVALID_CONTENT', 'If-Match invalide : format "plan-N" attendu', correlationId)
  }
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
  const commande = SimulationApply.safeParse(corps)
  if (!commande.success) {
    return problemDetail('INVALID_CONTENT', 'contrat d’application de simulation invalide', correlationId)
  }
  try {
    const resultat = await appliquerSimulation(getPool(), {
      simulationId,
      acteurId: session.userId,
      correlationId,
      cleIdempotence: cleIdempotence.data,
      workOrderIds: commande.data.workOrderIds,
      previewToken: commande.data.previewToken,
      motif: commande.data.reason,
      versionAttendue,
    }, optionsHorlogeRecette())
    return NextResponse.json(SimulationApplyResponse.parse({
      schemaVersion: 1,
      planVersion: resultat.version,
      appliedWorkOrderIds: resultat.appliedWorkOrderIds,
      remainingWorkOrderIds: resultat.remainingWorkOrderIds,
      variantRequired: resultat.variantRequired,
      correlationId: resultat.correlationId,
      rejoue: resultat.rejoue,
    }))
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
