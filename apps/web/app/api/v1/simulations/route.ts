// POST /api/v1/simulations — crée un brouillon de simulation et son job (MES-015).
// Droit minimal : aps.simulate. Répond 202 avec identifiants et URL de suivi.

import { controlerDroit, creerSimulationAvecJob, enTransaction } from '@mespa/persistence'
import { fingerprint } from '@mespa/contracts'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }

  const pool = getPool()
  let corps: unknown
  try {
    corps = await req.json()
  } catch {
    return problemDetail('INVALID_CONTENT', 'corps JSON invalide', correlationId)
  }

  const c = corps as Record<string, unknown>
  if (typeof c.sectionId !== 'string') {
    return problemDetail('INVALID_CONTENT', 'sectionId (chaîne) requis', correlationId)
  }

  try {
    const sectionId = c.sectionId
    await enTransaction(pool, async client => {
      await controlerDroit(client, session.userId, 'aps.simulate', sectionId)
    })

    // La photographie d'entrée est fournie par l'appelant (construite depuis la base).
    // Pour le pilote, on accepte un payload explicite ; le câblage automatique
    // depuis les référentiels arrive avec le module gammes.
    const payload = c.payload ?? { sectionId, referenceDate: new Date().toISOString() }
    const empreinte = fingerprint(payload)

    const { simulation, job } = await creerSimulationAvecJob(pool, {
      sectionId,
      authorId: session.userId,
      fingerprint: empreinte,
      payload,
      label: typeof c.label === 'string' ? c.label : '',
      parentSimulationId: typeof c.parentSimulationId === 'string' ? c.parentSimulationId : undefined,
    })

    return NextResponse.json(
      {
        schemaVersion: 1,
        simulationId: simulation.id,
        jobId: job.id,
        correlationId,
        statusUrl: `/api/v1/simulations/${simulation.id}`,
      },
      { status: 202 },
    )
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
