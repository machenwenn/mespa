import { CreateLock, LockResult, Uuid } from '@mespa/contracts'
import { poserVerrou, readOperationSection } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { problemDetail } from '@/lib/erreurs'
import { lireCommandePlanning, reponseErreurPlanning, sourceContextePlanning } from '@/lib/planning-command'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

const HORIZON_S = 90 * 24 * 3600

export async function POST(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const lecture = await lireCommandePlanning(req, CreateLock)
  if (!lecture.ok) return lecture.response
  const { commande } = lecture
  const { id: operationId } = await params
  if (!Uuid.safeParse(operationId).success) return problemDetail('NOT_FOUND', 'opération introuvable', commande.correlationId)
  const pool = getPool()
  try {
    const sectionId = await readOperationSection(pool, operationId)
    const resultat = await poserVerrou(pool, {
      sectionId,
      operationId,
      versionAttendue: commande.versionAttendue,
      motif: commande.body.reason,
      acteurId: commande.session.userId,
      correlationId: commande.correlationId,
      cleIdempotence: commande.cleIdempotence,
      contexte: sourceContextePlanning(sectionId, Date.now(), HORIZON_S),
    })
    return NextResponse.json(LockResult.parse({
      schemaVersion: 1,
      lockId: resultat.lockId,
      planVersion: resultat.version,
      correlationId: commande.correlationId,
      rejoue: resultat.rejoue,
    }), { status: 201 })
  } catch (erreur) {
    return reponseErreurPlanning(erreur, commande.correlationId)
  }
}
