import { CreateSimulation, IdempotencyKey, SimulationAccepted } from '@mespa/contracts'
import { soumettreSimulationServeur } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'
import { estCsrfValide } from '@/lib/csrf'
import { dateRecette } from '@/lib/horloge-recette'

export const dynamic = 'force-dynamic'

const TAILLE_MAX_CORPS = 64 * 1024

export async function POST(req: NextRequest): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }
  if (!estCsrfValide(req)) {
    return problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId)
  }
  const contentLength = Number(req.headers.get('content-length') ?? 0)
  if (contentLength > TAILLE_MAX_CORPS) {
    return problemDetail('INVALID_CONTENT', 'corps de requête trop volumineux', correlationId)
  }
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
  if (JSON.stringify(corps).length > TAILLE_MAX_CORPS) {
    return problemDetail('INVALID_CONTENT', 'corps de requête trop volumineux', correlationId)
  }
  const commande = CreateSimulation.safeParse(corps)
  if (!commande.success) {
    return problemDetail('INVALID_CONTENT', 'contrat de création de simulation invalide', correlationId, {
      issues: commande.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })),
    })
  }

  try {
    const resultat = await soumettreSimulationServeur(getPool(), {
      acteurId: session.userId,
      correlationId,
      referenceDate: dateRecette(),
      cleIdempotence: cleIdempotence.data,
      commande: commande.data,
    })
    const accepted = SimulationAccepted.parse({
      schemaVersion: 1,
      simulationId: resultat.simulationId,
      jobId: resultat.jobId,
      inputId: resultat.inputId,
      revision: resultat.revision,
      correlationId: resultat.correlationId,
      statusUrl: resultat.statusUrl,
    })
    return NextResponse.json(accepted, { status: 202 })
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
