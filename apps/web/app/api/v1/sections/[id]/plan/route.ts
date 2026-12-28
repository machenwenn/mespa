import { PlanProjection, PlanQuery, Uuid } from '@mespa/contracts'
import { readGanttProjection } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

export async function GET(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  const { id: sectionId } = await params
  if (!Uuid.safeParse(sectionId).success) return problemDetail('NOT_FOUND', 'section introuvable', correlationId)
  const query = PlanQuery.safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()))
  if (!query.success) {
    return problemDetail('INVALID_CONTENT', 'paramètres de projection invalides', correlationId, {
      issues: query.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })),
    })
  }
  try {
    const projection = await readGanttProjection(getPool(), {
      sectionId,
      actorId: session.userId,
      from: query.data.from,
      to: query.data.to,
      cursor: query.data.cursor,
      limit: query.data.limit,
      includeCompleted: query.data.includeCompleted === 'true',
      operationId: query.data.operationId,
      search: query.data.search,
      unplacedCursor: query.data.unplacedCursor,
      unplacedLimit: query.data.unplacedLimit,
    })
    const body = PlanProjection.parse(projection)
    return NextResponse.json(body, {
      headers: {
        etag: body.etag,
        'cache-control': 'no-store',
      },
    })
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
