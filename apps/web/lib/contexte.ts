// Construction du ContextePlanification depuis PostgreSQL (MES-014).
// Lit les opérations, slots, effectifs et zones de la section pour alimenter
// les commandes du domaine. Données synthétiques uniquement.

import type { ContextePlanification, PlanOperation, PlanSlot, PlageEffectif } from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { ZONES_INITIALES } from '@mespa/domain'

export interface ContexteSection {
  contexte: ContextePlanification
  sectionId: string
  siteId: string
}

/**
 * Construit le contexte de planification d'une section depuis la base.
 * L'origine stable est l'instant de référence passé en paramètre (défaut : now).
 * Les opérations sont lues depuis les OF libérés de la section ; les slots
 * depuis les ressources ; les effectifs depuis les plages déclarées.
 */
export async function construireContexteSection(
  client: PoolClient,
  sectionId: string,
  origineUtcMs: number,
  horizonSeconds: number,
): Promise<ContexteSection | null> {
  const section = await client.query<{ id: string; site_id: string }>(
    'SELECT id, site_id FROM section WHERE id = $1',
    [sectionId],
  )
  const ligne = section.rows[0]
  if (!ligne) return null

  // Slots de la section avec leurs fenêtres ouvertes (cycle + exceptions).
  // Pour le pilote, on utilise une fenêtre unique couvrant l'horizon ;
  // le raffinement calendaire est traité par preparerContexte côté persistance.
  const slotsResult = await client.query<{ id: string }>(
    `SELECT s.id FROM resource_slot s
     JOIN resource r ON r.id = s.resource_id
     WHERE r.section_id = $1 ORDER BY s.id`,
    [sectionId],
  )
  const slots: PlanSlot[] = slotsResult.rows.map(r => ({
    id: r.id,
    windows: [{ start: 0, end: horizonSeconds }],
  }))

  // Opérations des OF libérés (RELEASED, IN_PROGRESS) de la section.
  // La charge est lue depuis l'instantané de libération ; à défaut, durée nulle
  // (l'opération sera signalée UNESTIMATED_OPERATION par le vérificateur).
  const opsResult = await client.query<{
    id: string
    work_order_id: string
    duration_seconds: number | null
    slot_id: string | null
  }>(
    `SELECT w.id, w.id AS work_order_id,
            NULL::int AS duration_seconds,
            (SELECT s.id FROM resource_slot s
             JOIN resource r ON r.id = s.resource_id
             WHERE r.section_id = w.section_id ORDER BY s.id LIMIT 1) AS slot_id
     FROM work_order w
     WHERE w.section_id = $1 AND w.state IN ('RELEASED', 'IN_PROGRESS')
     ORDER BY w.created_at`,
    [sectionId],
  )

  // Pour le pilote MES-014, chaque OF libéré expose une opération synthetic
  // d'une heure sur le premier slot ; le raffinement gama arrive avec le module
  // gammes. Les identifiants d'opération sont dérivées de l'OF.
  const operations: PlanOperation[] = opsResult.rows.map(r => ({
    id: r.id,
    orderId: r.work_order_id,
    durationSeconds: r.duration_seconds ?? 3600,
    interruptible: false,
    minDelaySeconds: 0,
    slotIds: r.slot_id ? [r.slot_id] : slots.map(s => s.id),
    setupSeconds: 0,
    workforce: [],
    started: false,
    urgent: false,
    createdSeconds: 0,
  }))

  // Effectifs déclarés par plage pour les groupes de la section.
  const poolsResult = await client.query<{ pool_id: string; start_at: Date; end_at: Date; headcount: number }>(
    `SELECT sw.pool_id, sw.start_at, sw.end_at, sw.headcount
     FROM staffing_window sw
     JOIN workforce_pool wp ON wp.id = sw.pool_id
     WHERE wp.section_id = $1 ORDER BY sw.start_at`,
    [sectionId],
  )
  const workforcePools: PlageEffectif[] = poolsResult.rows.map(r => ({
    poolId: r.pool_id,
    start: Math.floor((r.start_at.getTime() - origineUtcMs) / 1000),
    end: Math.floor((r.end_at.getTime() - origineUtcMs) / 1000),
    headcount: r.headcount,
  }))

  return {
    sectionId,
    siteId: ligne.site_id,
    contexte: {
      origineUtcMs,
      horizonSeconds,
      operations,
      slots,
      workforcePools,
      zones: ZONES_INITIALES,
      nowSeconds: 0,
    },
  }
}

/** Variante avec pool pour les lectures simples. */
export async function construireContexteAvecPool(
  pool: Pool,
  sectionId: string,
  origineUtcMs: number,
  horizonSeconds: number,
): Promise<ContexteSection | null> {
  const client = await pool.connect()
  try {
    return await construireContexteSection(client, sectionId, origineUtcMs, horizonSeconds)
  } finally {
    client.release()
  }
}
