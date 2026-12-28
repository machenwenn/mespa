import { RemoveLock, Uuid } from '@mespa/contracts'
import { retirerVerrou } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { problemDetail } from '@/lib/erreurs'
import { lireCommandePlanning, reponseErreurPlanning } from '@/lib/planning-command'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

export async function DELETE(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const lecture = await lireCommandePlanning(req, RemoveLock)
  if (!lecture.ok) return lecture.response
  const { commande } = lecture
  const { id: verrouId } = await params
  if (!Uuid.safeParse(verrouId).success) return problemDetail('NOT_FOUND', 'verrou introuvable', commande.correlationId)
  try {
    const resultat = await retirerVerrou(getPool(), {
      verrouId,
      acteurId: commande.session.userId,
      correlationId: commande.correlationId,
      cleIdempotence: commande.cleIdempotence,
      motif: commande.body.reason,
      versionAttendue: commande.versionAttendue,
    })
    return NextResponse.json({
      schemaVersion: 1,
      verrouId: resultat.verrouId,
      sectionId: resultat.sectionId,
      correlationId: commande.correlationId,
    })
  } catch (erreur) {
    return reponseErreurPlanning(erreur, commande.correlationId)
  }
}
