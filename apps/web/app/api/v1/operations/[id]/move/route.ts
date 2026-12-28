// POST /api/v1/operations/{id}/move — translation temporelle stricte (MES-014).
// Droit minimal : planning.move (+ planning.lock si verrou demandé).
// Corps strict : seul le nouvel instant de début est accepté (REQ-GANTT-003).
// En-têtes : If-Match (version attendue), Idempotency-Key.

import {
  deplacerOperation,
  ErreurCommandePlanning,
} from '@mespa/persistence'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { construireContexteAvecPool } from '@/lib/contexte'
import { getPool } from '@/lib/db'
import { erreurVersProblem, problemDetail } from '@/lib/erreurs'
import { lireSession } from '@/lib/session'
import { estCsrfValide } from '@/lib/csrf'

export const dynamic = 'force-dynamic'

interface Params {
  params: Promise<{ id: string }>
}

const HORIZON_S = 30 * 24 * 3600

export async function POST(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = await lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }
  if (!estCsrfValide(req)) {
    return problemDetail('FORBIDDEN', 'origine ou jeton CSRF refusé', correlationId)
  }

  const { id: operationId } = await params
  const pool = getPool()

  // En-têtes exigés.
  const cleIdempotence = req.headers.get('idempotency-key')
  if (!cleIdempotence) {
    return problemDetail('PRECONDITION_REQUIRED', 'en-tête Idempotency-Key requis', correlationId)
  }
  const ifMatch = req.headers.get('if-match')
  if (!ifMatch) {
    return problemDetail('PRECONDITION_REQUIRED', 'en-tête If-Match requis', correlationId)
  }
  const versionAttendue = Number.parseInt(ifMatch.replace(/"/g, '').replace('plan-', ''), 10)
  if (Number.isNaN(versionAttendue)) {
    return problemDetail('INVALID_CONTENT', 'If-Match invalide : format "plan-N" attendu', correlationId)
  }

  let corps: unknown
  try {
    corps = await req.json()
  } catch {
    return problemDetail('INVALID_CONTENT', 'corps JSON invalide', correlationId)
  }

  // Schéma strict : seules les propriétés connues sont acceptées.
  const c = corps as Record<string, unknown>
  const clefsAutorisees = new Set(['schemaVersion', 'startAt', 'lock', 'reason', 'sectionId'])
  for (const cle of Object.keys(c)) {
    if (!clefsAutorisees.has(cle)) {
      return problemDetail('INVALID_CONTENT', `propriété inconnue refusée : ${cle}`, correlationId)
    }
  }
  if (typeof c.startAt !== 'string' || typeof c.reason !== 'string' || typeof c.sectionId !== 'string') {
    return problemDetail('INVALID_CONTENT', 'startAt, reason et sectionId (chaînes) requis', correlationId)
  }

  const sectionId = c.sectionId
  const origineUtcMs = Date.now()

  try {
    const ctx = await construireContexteAvecPool(pool, sectionId, origineUtcMs, HORIZON_S)
    if (!ctx) {
      return problemDetail('NOT_FOUND', `section ${sectionId} introuvable`, correlationId)
    }

    const resultat = await deplacerOperation(pool, {
      sectionId,
      acteurId: session.userId,
      correlationId,
      cleIdempotence,
      motif: c.reason,
      operationId,
      nouveauDebut: new Date(c.startAt),
      versionAttendue,
      verrou: c.lock === true ? { motif: c.reason } : null,
      contexte: ctx.contexte,
    })

    return NextResponse.json({
      schemaVersion: 1,
      planVersion: resultat.version,
      segments: resultat.segments,
      correlationId: resultat.correlationId,
    })
  } catch (erreur) {
    if (erreur instanceof ErreurCommandePlanning && erreur.code === 'VERSION_STALE') {
      return problemDetail('VERSION_STALE', erreur.message, correlationId)
    }
    return erreurVersProblem(erreur, correlationId)
  }
}
