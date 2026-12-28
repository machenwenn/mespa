import { controlerDroit, enTransaction, lireVersions } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { construireContexteAvecPool } from '@/lib/contexte'
import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

const HORIZON_DEFAUT_S = 30 * 24 * 3600

interface Params {
  params: Promise<{ id: string }>
}

export async function GET(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }

  const { id: sectionId } = await params
  const pool = getPool()

  try {
    await enTransaction(pool, async client => {
      await controlerDroit(client, session.userId, 'planning.read', sectionId)
    })

    const origineUtcMs = Date.now()
    const includeCompleted = req.nextUrl.searchParams.get('includeCompleted') === 'true'
    const ctx = await construireContexteAvecPool(pool, sectionId, origineUtcMs, HORIZON_DEFAUT_S, { includeCompleted })
    if (!ctx) {
      return problemDetail('NOT_FOUND', `section ${sectionId} introuvable`, correlationId)
    }

    const versions = await lireVersions(pool, sectionId)
    const courante = versions[versions.length - 1]
    const version = courante?.version ?? 0
    const fromParam = req.nextUrl.searchParams.get('from')
    const toParam = req.nextUrl.searchParams.get('to')
    const from = fromParam ? Number.parseInt(fromParam, 10) : 0
    const to = toParam ? Number.parseInt(toParam, 10) : HORIZON_DEFAUT_S
    const operationsParId = new Map(ctx.contexte.operations.map(operation => [operation.id, operation]))
    const diagnosticsParOperation = new Map(ctx.projection.diagnostics
      .filter(diagnostic => diagnostic.operationId)
      .map(diagnostic => [diagnostic.operationId!, diagnostic]))
    const orderIdsLegacy = new Map(ctx.projection.diagnostics
      .filter(diagnostic => diagnostic.operationId)
      .map(diagnostic => [diagnostic.operationId!, diagnostic.orderId]))

    const segments = (courante?.segments ?? [])
      .map(segment => ({
        operationId: segment.operationId,
        orderId: operationsParId.get(segment.operationId)?.orderId ?? ctx.projection.operationOrderIds[segment.operationId] ?? orderIdsLegacy.get(segment.operationId) ?? null,
        slotId: segment.slotId,
        startAt: segment.startAt,
        endAt: segment.endAt,
        phases: segment.phases,
        startSec: Math.floor((new Date(segment.startAt).getTime() - origineUtcMs) / 1000),
        endSec: Math.floor((new Date(segment.endAt).getTime() - origineUtcMs) / 1000),
      }))
      .filter(segment => segment.endSec > from && segment.startSec < to)
      .map(segment => ({
        operationId: segment.operationId,
        orderId: segment.orderId,
        slotId: segment.slotId,
        startAt: segment.startAt,
        endAt: segment.endAt,
        phases: segment.phases,
      }))

    const placedIds = new Set((courante?.segments ?? []).map(segment => segment.operationId))
    const operations = ctx.projection.operations.map(operation => ({
      operationId: operation.operationId,
      orderId: operation.orderId,
      code: operation.code,
      position: operation.position,
      orderState: operation.orderState,
      operationState: operation.operationState,
      durationSeconds: operation.durationSeconds,
      remainingSeconds: operation.remainingSeconds,
      placed: placedIds.has(operation.operationId),
      interruptible: operation.interruptible,
      pauseRule: operation.pauseRule,
      slotIds: operation.slotIds,
      predecessors: operation.predecessors.map(predecessor => ({
        operationId: predecessor.id,
        delaySeconds: predecessor.delaySeconds,
        completedAt: predecessor.completedAt?.toISOString() ?? null,
      })),
      earliestStartSeconds: operationsParId.get(operation.operationId)?.earliestStartSeconds,
    }))
    const unplaced = operations.filter(operation => !operation.placed && operation.remainingSeconds > 0).map(operation => {
      const diagnostic = diagnosticsParOperation.get(operation.operationId)
      return {
        operationId: operation.operationId,
        orderId: operation.orderId,
        reasons: [{
          code: diagnostic?.code ?? 'NOT_PLACED',
          detail: diagnostic?.detail ?? 'opération complète sans segment engagé',
        }],
      }
    })
    const etag = `"plan-${version}"`
    return NextResponse.json(
      {
        schemaVersion: 1,
        sectionId,
        version,
        etag,
        generatedAt: new Date(origineUtcMs).toISOString(),
        segments,
        operations,
        unplaced,
        diagnostics: ctx.projection.diagnostics,
        totalRemainingSeconds: ctx.projection.operations.reduce((total, operation) => total + operation.remainingSeconds, 0),
      },
      { headers: { etag } },
    )
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
