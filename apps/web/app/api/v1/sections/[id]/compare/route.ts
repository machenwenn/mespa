// GET /api/v1/sections/{id}/compare — compare deux versions du plan (MES-015).
// Droit minimal : planning.read. Calcule les indicateurs de chaque version et
// leurs écarts (REQ-APS-009, cas CMP-01).

import { controlerDroit, enTransaction, lireVersions } from '@mespa/persistence'
import { calculerIndicateurs, comparerIndicateurs } from '@mespa/domain'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { construireContexteAvecPool } from '@/lib/contexte'
import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

const HORIZON_S = 30 * 24 * 3600

export async function GET(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }

  const { id: sectionId } = await params
  const pool = getPool()

  const fromParam = req.nextUrl.searchParams.get('from')
  const toParam = req.nextUrl.searchParams.get('to')
  if (!fromParam || !toParam) {
    return problemDetail('INVALID_CONTENT', 'paramètres from et to (numéros de version) requis', correlationId)
  }
  const versionFrom = Number.parseInt(fromParam, 10)
  const versionTo = Number.parseInt(toParam, 10)
  if (Number.isNaN(versionFrom) || Number.isNaN(versionTo)) {
    return problemDetail('INVALID_CONTENT', 'from et to doivent être des numéros de version', correlationId)
  }

  try {
    await enTransaction(pool, async client => {
      await controlerDroit(client, session.userId, 'planning.read', sectionId)
    })

    const origineUtcMs = Date.now()
    const ctx = await construireContexteAvecPool(pool, sectionId, origineUtcMs, HORIZON_S)
    if (!ctx) {
      return problemDetail('NOT_FOUND', `section ${sectionId} introuvable`, correlationId)
    }

    const versions = await lireVersions(pool, sectionId)
    const vFrom = versions.find(v => v.version === versionFrom)
    const vTo = versions.find(v => v.version === versionTo)
    if (!vFrom || !vTo) {
      return problemDetail('NOT_FOUND', 'version de comparaison introuvable', correlationId)
    }

    const origine = ctx.contexte.origineUtcMs
    const fenetre = { debut: 0, fin: HORIZON_S }

    const segmentsDe = (v: typeof vFrom) =>
      v.segments.map(s => ({
        operationId: s.operationId,
        slotId: s.slotId,
        start: Math.floor((new Date(s.startAt).getTime() - origine) / 1000),
        end: Math.floor((new Date(s.endAt).getTime() - origine) / 1000),
      }))

    const indFrom = calculerIndicateurs({
      operations: ctx.contexte.operations,
      segments: segmentsDe(vFrom),
      fenetre,
      maintenantSeconds: 0,
    })
    const indTo = calculerIndicateurs({
      operations: ctx.contexte.operations,
      segments: segmentsDe(vTo),
      segmentsReference: segmentsDe(vFrom),
      fenetre,
      maintenantSeconds: 0,
    })

    const ecarts = comparerIndicateurs(indFrom, indTo)

    return NextResponse.json({
      schemaVersion: 1,
      sectionId,
      from: { version: versionFrom, indicateurs: serialiser(indFrom) },
      to: { version: versionTo, indicateurs: serialiser(indTo) },
      ecarts,
      correlationId,
    })
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}

function serialiser(ind: ReturnType<typeof calculerIndicateurs>) {
  return {
    ofIncomplets: ind.ofIncomplets,
    retardCumuleSeconds: ind.retardCumuleSeconds,
    retardMaxSeconds: ind.retardMaxSeconds,
    ofUrgentsEnRetard: ind.ofUrgentsEnRetard,
    operationsDeplacees: ind.operationsDeplacees,
    decalageAbsoluSeconds: ind.decalageAbsoluSeconds,
    chargeParSlot: Object.fromEntries(ind.chargeParSlot),
    picEffectifParGroupe: Object.fromEntries(ind.picEffectifParGroupe),
  }
}
