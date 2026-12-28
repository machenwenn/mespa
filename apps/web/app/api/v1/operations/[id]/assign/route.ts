import { AssignOperation, MoveResult, Uuid } from '@mespa/contracts'
import { affecterOperationInitiale, readOperationSection } from '@mespa/persistence'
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
  const lecture = await lireCommandePlanning(req, AssignOperation)
  if (!lecture.ok) return lecture.response
  const { commande } = lecture
  const { id: operationId } = await params
  if (!Uuid.safeParse(operationId).success) return problemDetail('NOT_FOUND', 'opération introuvable', commande.correlationId)
  const pool = getPool()
  try {
    const sectionId = await readOperationSection(pool, operationId)
    const resultat = await affecterOperationInitiale(pool, {
      sectionId,
      acteurId: commande.session.userId,
      correlationId: commande.correlationId,
      cleIdempotence: commande.cleIdempotence,
      motif: commande.body.reason,
      operationId,
      slotId: commande.body.slotId,
      nouveauDebut: new Date(commande.body.startAt),
      versionAttendue: commande.versionAttendue,
      verrou: commande.body.lock ? { motif: commande.body.reason } : null,
      contexte: sourceContextePlanning(sectionId, Date.now(), HORIZON_S),
    })
    return NextResponse.json(MoveResult.parse({
      schemaVersion: 1,
      planVersion: resultat.version,
      segments: resultat.segments,
      correlationId: resultat.correlationId,
      rejoue: resultat.rejoue,
    }))
  } catch (erreur) {
    return reponseErreurPlanning(erreur, commande.correlationId)
  }
}
