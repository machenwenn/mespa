import { ScenarioListResponse } from '@mespa/contracts'
import { listerScenariosSection } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { dateRecette } from '@/lib/horloge-recette'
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
  const limitValue = req.nextUrl.searchParams.get('limit')
  const limit = limitValue === null ? undefined : Number(limitValue)
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)) {
    return problemDetail('INVALID_CONTENT', 'limit doit être un entier entre 1 et 50', correlationId)
  }
  try {
    const result = await listerScenariosSection(getPool(), {
      sectionId,
      acteurId: session.userId,
      correlationId,
      limit,
      cursor: req.nextUrl.searchParams.get('cursor') ?? undefined,
      now: dateRecette(),
    })
    return NextResponse.json(ScenarioListResponse.parse({
      schemaVersion: 1,
      sectionId,
      scenarios: result.scenarios.map(scenario => ({
        ...scenario,
        schemaVersion: 1,
        correlationId,
        job: { ...scenario.job, schemaVersion: 1, correlationId },
      })),
      nextCursor: result.nextCursor,
      correlationId,
    }))
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
