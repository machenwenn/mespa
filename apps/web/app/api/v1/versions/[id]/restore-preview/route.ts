import { RestorePreview, RestorePreviewResponse } from '@mespa/contracts'
import { previsualiserRestaurationEngagement } from '@mespa/persistence'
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
  const { id: versionId } = await params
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
  const commande = RestorePreview.safeParse(corps)
  if (!commande.success) return problemDetail('INVALID_CONTENT', 'contrat de prévisualisation de restauration invalide', correlationId)
  try {
    const resultat = await previsualiserRestaurationEngagement(getPool(), {
      versionId,
      acteurId: session.userId,
      correlationId,
      motif: commande.data.reason,
    }, optionsHorlogeRecette())
    return NextResponse.json(RestorePreviewResponse.parse({
      schemaVersion: 1,
      previewToken: resultat.previewToken,
      targetVersion: resultat.targetVersion,
      expectedVersion: resultat.expectedVersion,
      expiresAt: resultat.expiresAt,
      modifications: resultat.modifications,
      differences: resultat.differences,
      segments: resultat.segments,
      correlationId,
    }), { status: 202 })
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
