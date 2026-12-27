// GET /api/v1/sections/{id}/plan — projection fenêtrée du plan engagé (MES-014).
// Droit minimal : planning.read. Répond avec ETag, version et horodatage.
// Le périmètre est contrôlé côté serveur : jamais de confiance au client.

import { controlerDroit, enTransaction, lireVersions } from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { construireContexteAvecPool } from '@/lib/contexte'
import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

const HORIZON_DEFAUT_S = 30 * 24 * 3600 // 30 jours

interface Params {
  params: Promise<{ id: string }>
}

export async function GET(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }

  const { id: sectionId } = await params
  const pool = getPool()

  try {
    // Contrôle du droit de lecture sur la section.
    await enTransaction(pool, async client => {
      await controlerDroit(client, session.userId, 'planning.read', sectionId)
    })

    const origineUtcMs = Date.now()
    const ctx = await construireContexteAvecPool(pool, sectionId, origineUtcMs, HORIZON_DEFAUT_S)
    if (!ctx) {
      return problemDetail('NOT_FOUND', `section ${sectionId} introuvable`, correlationId)
    }

    const versions = await lireVersions(pool, sectionId)
    const courante = versions[versions.length - 1]
    if (!courante) {
      // Aucun plan engagé : projection vide, version 0.
      return NextResponse.json(
        {
          schemaVersion: 1,
          sectionId,
          version: 0,
          etag: `"plan-0"`,
          generatedAt: new Date(origineUtcMs).toISOString(),
          segments: [],
        },
        { headers: { etag: '"plan-0"' } },
      )
    }

    // Fenêtrage : paramètres from/to en secondes relatives à l'origine.
    const fromParam = req.nextUrl.searchParams.get('from')
    const toParam = req.nextUrl.searchParams.get('to')
    const from = fromParam ? Number.parseInt(fromParam, 10) : 0
    const to = toParam ? Number.parseInt(toParam, 10) : HORIZON_DEFAUT_S

    const origineMs = ctx.contexte.origineUtcMs
    const segments = courante.segments
      .map(s => ({
        operationId: s.operationId,
        orderId: '',
        slotId: s.slotId,
        startAt: s.startAt,
        endAt: s.endAt,
        startSec: Math.floor((new Date(s.startAt).getTime() - origineMs) / 1000),
        endSec: Math.floor((new Date(s.endAt).getTime() - origineMs) / 1000),
      }))
      .filter(s => s.endSec > from && s.startSec < to)
      .map(s => ({
        operationId: s.operationId,
        orderId: s.orderId,
        slotId: s.slotId,
        startAt: s.startAt,
        endAt: s.endAt,
      }))

    const etag = `"plan-${courante.version}"`
    return NextResponse.json(
      {
        schemaVersion: 1,
        sectionId,
        version: courante.version,
        etag,
        generatedAt: new Date(origineUtcMs).toISOString(),
        segments,
      },
      { headers: { etag } },
    )
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
