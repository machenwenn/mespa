import { PreviewProfile, ProfilePreviewResponse } from '@mespa/contracts'
import { apercuProfil } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'
import { estCsrfValide } from '@/lib/csrf'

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
  const contentLength = Number(req.headers.get('content-length') ?? 0)
  if (contentLength > TAILLE_MAX_CORPS) return problemDetail('INVALID_CONTENT', 'corps de requête trop volumineux', correlationId)
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return problemDetail('INVALID_CONTENT', 'corps JSON invalide', correlationId)
  }
  if (JSON.stringify(body).length > TAILLE_MAX_CORPS) return problemDetail('INVALID_CONTENT', 'corps de requête trop volumineux', correlationId)
  const command = PreviewProfile.safeParse(body)
  if (!command.success) {
    return problemDetail('INVALID_CONTENT', 'contrat d’aperçu de profil invalide', correlationId, {
      issues: command.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })),
    })
  }
  const { id: sectionId } = await params
  try {
    const result = await apercuProfil(getPool(), {
      sectionId,
      acteurId: session.userId,
      correlationId,
      workOrderIds: command.data.workOrderIds as [string, string],
      profileId: command.data.profileId,
      candidate: command.data.profile,
      referenceDate: command.data.referenceDate ? new Date(command.data.referenceDate) : new Date(),
      horizonSeconds: command.data.horizonSeconds,
    })
    return NextResponse.json(ProfilePreviewResponse.parse({ ...result, correlationId }))
  } catch (error) {
    return erreurVersProblem(error, correlationId)
  }
}
