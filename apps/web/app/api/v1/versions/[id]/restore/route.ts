// POST /api/v1/versions/{id}/restore — restaure une version par nouvel engagement (MES-015).
// Droit minimal : planning.restore. La restauration crée une NOUVELLE version
// validée contre les contraintes actuelles (REQ-HIST-001) ; l'historique n'est
// jamais réécrit.

import {
  controlerDroit,
  enTransaction,
  ErreurCommandePlanning,
  lireSegmentsActifs,
  lireVerrousActifs,
  lireExceptionsChevauchantes,
  preparerContexte,
  verrouillerSection,
  appendAudit,
  appendOutbox,
  absolu,
  relatif,
} from '@mespa/persistence'
import { previsualiserRestauration } from '@mespa/domain'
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

export async function POST(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const correlationId = crypto.randomUUID()
  const session = lireSession(req)
  if (!session) {
    return problemDetail('UNAUTHENTICATED', 'session absente ou expirée', correlationId)
  }

  const { id: versionId } = await params
  const pool = getPool()

  const cleIdempotence = req.headers.get('idempotency-key')
  if (!cleIdempotence) {
    return problemDetail('PRECONDITION_REQUIRED', 'en-tête Idempotency-Key requis', correlationId)
  }

  let corps: unknown
  try {
    corps = await req.json()
  } catch {
    return problemDetail('INVALID_CONTENT', 'corps JSON invalide', correlationId)
  }

  const c = corps as Record<string, unknown>
  if (typeof c.sectionId !== 'string' || typeof c.reason !== 'string') {
    return problemDetail('INVALID_CONTENT', 'sectionId et reason (chaînes) requis', correlationId)
  }

  const sectionId = c.sectionId

  try {
    const origineUtcMs = Date.now()
    const ctx = await construireContexteAvecPool(pool, sectionId, origineUtcMs, HORIZON_S)
    if (!ctx) {
      return problemDetail('NOT_FOUND', `section ${sectionId} introuvable`, correlationId)
    }

    const resultat = await enTransaction(pool, async client => {
      await controlerDroit(client, session.userId, 'planning.restore', sectionId)

      // Vérifie que la version cible appartient à la section.
      const v = await client.query<{ id: string; section_id: string; version: number }>(
        'SELECT id, section_id, version FROM plan_version WHERE id = $1',
        [versionId],
      )
      const version = v.rows[0]
      if (!version || version.section_id !== sectionId) {
        throw new ErreurCommandePlanning('NOT_FOUND', 'version introuvable sur cette section')
      }

      const courante = await verrouillerSection(client, sectionId)
      if (!courante) throw new ErreurCommandePlanning('NOT_FOUND', 'aucun plan engagé sur cette section')

      // Relit les segments de la version cible et l'état actif.
      const origine = ctx.contexte.origineUtcMs
      const cibles = await client.query<{ operation_id: string; slot_id: string; start_at: Date; end_at: Date }>(
        'SELECT operation_id, slot_id, start_at, end_at FROM plan_segment WHERE version_id = $1 ORDER BY start_at',
        [versionId],
      )
      const segmentsCibles = cibles.rows.map(r => ({
        operationId: r.operation_id,
        slotId: r.slot_id,
        start: relatif(origine, r.start_at),
        end: relatif(origine, r.end_at),
      }))

      const actifs = await lireSegmentsActifs(client, sectionId, origine)
      const verrous = await lireVerrousActifs(client, sectionId, origine)
      const slotIds = [...new Set([...segmentsCibles, ...actifs].map(s => s.slotId))]
      const exceptions = await lireExceptionsChevauchantes(client, slotIds, origine, origine + HORIZON_S * 1000)
      const contexte = preparerContexte(ctx.contexte, exceptions, verrous)

      // Revalidation contre les contraintes ACTUELLES.
      const preview = previsualiserRestauration(contexte, actifs, segmentsCibles)
      if (!preview.ok) {
        throw new ErreurCommandePlanning('CONFLICT', 'restauration refusée par les contraintes actuelles', preview.violations)
      }

      // Nouvel engagement : nouvelle version, jamais de réécriture de l'historique.
      const nouvelleVersion = courante.version + 1
      const nv = await client.query<{ id: string }>(
        `INSERT INTO plan_version (section_id, version, parent_version_id, source, actor_id, motive)
         VALUES ($1, $2, $3, 'manual', $4, $5) RETURNING id`,
        [sectionId, nouvelleVersion, courante.id, session.userId, c.reason],
      )
      const versionId2 = nv.rows[0]!.id

      for (const s of segmentsCibles) {
        await client.query(
          'INSERT INTO plan_segment (version_id, operation_id, slot_id, start_at, end_at) VALUES ($1, $2, $3, $4, $5)',
          [versionId2, s.operationId, s.slotId, absolu(origine, s.start), absolu(origine, s.end)],
        )
      }

      await client.query('DELETE FROM plan_segment_active WHERE section_id = $1', [sectionId])
      for (const s of segmentsCibles) {
        await client.query(
          `INSERT INTO plan_segment_active (section_id, version_id, operation_id, slot_id, start_at, end_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [sectionId, versionId2, s.operationId, s.slotId, absolu(origine, s.start), absolu(origine, s.end)],
        )
      }

      await appendAudit(client, {
        actorId: session.userId,
        action: 'plan.restored',
        entity: 'plan',
        entityId: sectionId,
        scope: `section:${sectionId}`,
        correlationId,
        result: 'ok',
        motive: c.reason as string,
        payload: { restoredFromVersion: version.version, newVersion: nouvelleVersion },
      })
      await appendOutbox(client, sectionId, 'plan.committed', {
        schemaVersion: 1,
        planVersion: nouvelleVersion,
        scope: 'section',
        sectionId,
        source: 'restore',
        restoredFromVersion: version.version,
      })

      return { version: nouvelleVersion, restoredFromVersion: version.version }
    })

    return NextResponse.json({
      schemaVersion: 1,
      planVersion: resultat.version,
      restoredFromVersion: resultat.restoredFromVersion,
      correlationId,
    })
  } catch (erreur) {
    return erreurVersProblem(erreur, correlationId)
  }
}
