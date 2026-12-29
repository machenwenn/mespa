// GET /api/v1/sections/{id}/compare — compare deux versions du plan (MES-015).
// Droit minimal : planning.history. Calcule les indicateurs de chaque version et
// leurs écarts (REQ-APS-009, cas CMP-01).

import { VersionComparisonResponse } from '@mespa/contracts'
import { controlerDroit, enTransaction, lireVersions } from '@mespa/persistence'
import { calculerIndicateurs, comparerIndicateursDetaille } from '@mespa/domain'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { construireContexteAvecPool } from '@/lib/contexte'
import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { dateRecette } from '@/lib/horloge-recette'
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
      await controlerDroit(client, session.userId, 'planning.history', sectionId)
    })

    const origineUtcMs = dateRecette()?.getTime() ?? Date.now()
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
        phases: s.phases,
      }))

    const commun = {
      operations: ctx.contexte.operations,
      fenetre,
      maintenantSeconds: 0,
      zones: ctx.contexte.zones,
      secondesOuvertesParSlot: new Map(ctx.contexte.slots.map(slot => [
        slot.id,
        slot.windows.reduce((total, window) => total + Math.max(0, window.end - window.start), 0),
      ])),
    }
    const indFrom = calculerIndicateurs({
      ...commun,
      segments: segmentsDe(vFrom),
    })
    const indTo = calculerIndicateurs({
      ...commun,
      segments: segmentsDe(vTo),
      segmentsReference: segmentsDe(vFrom),
    })

    const ecarts = comparerIndicateursDetaille(indFrom, indTo)

    return NextResponse.json(VersionComparisonResponse.parse({
      schemaVersion: 1,
      sectionId,
      from: { version: versionFrom, indicateurs: serialiser(indFrom) },
      to: { version: versionTo, indicateurs: serialiser(indTo) },
      ecarts,
      correlationId,
    }))
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}

function serialiser(ind: ReturnType<typeof calculerIndicateurs>) {
  return {
    ofIncomplets: ind.ofIncomplets,
    ofSansEcheance: ind.ofSansEcheance,
    retardCumuleSeconds: ind.retardCumuleSeconds,
    retardMaxSeconds: ind.retardMaxSeconds,
    ofUrgentsEnRetard: ind.ofUrgentsEnRetard,
    operationsDeplacees: ind.operationsDeplacees,
    decalageAbsoluSeconds: ind.decalageAbsoluSeconds,
    operationsDeplaceesParZone: Object.fromEntries(ind.operationsDeplaceesParZone),
    setupCount: ind.setupCount,
    setupSeconds: ind.setupSeconds,
    chargeParSlot: Object.fromEntries(ind.chargeParSlot),
    ratioChargeParSlot: Object.fromEntries(ind.ratioChargeParSlot),
    picEffectifParGroupe: Object.fromEntries(ind.picEffectifParGroupe),
  }
}
