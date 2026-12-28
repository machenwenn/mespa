import { IdempotencyKey, ProfileListResponse, PublishProfile, PublishProfileResponse } from '@mespa/contracts'
import { listerProfils, publierProfil } from '@mespa/persistence'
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

export async function GET(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  if (!estCsrfValide(req)) {
    return problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId)
  }
  const { id: sectionId } = await params
  try {
    const profiles = await listerProfils(getPool(), { sectionId, acteurId: session.userId })
    return NextResponse.json(ProfileListResponse.parse({ schemaVersion: 1, sectionId, profiles, correlationId }))
  } catch (error) {
    return erreurVersProblem(error, correlationId)
  }
}

export async function POST(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  const key = IdempotencyKey.safeParse(req.headers.get('idempotency-key'))
  if (!key.success) return problemDetail('PRECONDITION_REQUIRED', 'en-tête Idempotency-Key UUID requis', correlationId)
  const contentLength = Number(req.headers.get('content-length') ?? 0)
  if (contentLength > TAILLE_MAX_CORPS) return problemDetail('INVALID_CONTENT', 'corps de requête trop volumineux', correlationId)
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return problemDetail('INVALID_CONTENT', 'corps JSON invalide', correlationId)
  }
  if (JSON.stringify(body).length > TAILLE_MAX_CORPS) return problemDetail('INVALID_CONTENT', 'corps de requête trop volumineux', correlationId)
  const command = PublishProfile.safeParse(body)
  if (!command.success) {
    return problemDetail('INVALID_CONTENT', 'contrat de publication de profil invalide', correlationId, {
      issues: command.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })),
    })
  }
  const { id: sectionId } = await params
  try {
    const result = await publierProfil(getPool(), {
      sectionId,
      acteurId: session.userId,
      correlationId,
      cleIdempotence: key.data,
      baseProfileId: command.data.baseProfileId,
      reason: command.data.reason,
      profile: command.data.profile,
    })
    return NextResponse.json(PublishProfileResponse.parse({ ...result.profile, correlationId, rejoue: result.rejoue }), { status: 201 })
  } catch (error) {
    return erreurVersProblem(error, correlationId)
  }
}
