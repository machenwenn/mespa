import {
  chargeEtapeGamme,
  liberer as validerLiberation,
  transitionAutorisee,
  type DiagnosticGamme,
  type EtatOF,
  type InstantaneLiberation,
} from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { enTransaction } from './db.js'
import { ErreurGamme, lireDefinitionGamme } from './gammes.js'
import { verrouillerPerimetreSections } from './verrous.js'

export interface OFCreé {
  id: string
  state: EtatOF
  lockVersion: number
}

export interface ResultatLiberationOF {
  operationIds: string[]
  rejoue: boolean
}

export async function creerOFTx(
  client: PoolClient,
  sectionId: string,
  input: {
    quantity: number
    unit: string
    dueAt?: Date
    articleRevisionId?: string
    ref?: { source: string; number: string; sequence?: string; observedAt: Date }
  },
): Promise<OFCreé> {
  const section = await client.query<{ site_id: string }>('SELECT site_id FROM section WHERE id = $1', [sectionId])
  const siteId = section.rows[0]?.site_id
  if (!siteId) throw new ErreurGamme(`section ${sectionId} introuvable`)
  if (input.articleRevisionId) {
    const revision = await client.query<{ site_id: string; unit: string }>(
      `SELECT a.site_id, a.unit FROM article_revision ar
       JOIN article a ON a.id = ar.article_id WHERE ar.id = $1`,
      [input.articleRevisionId],
    )
    const ligne = revision.rows[0]
    if (!ligne || ligne.site_id !== siteId) {
      throw new ErreurGamme('révision article étrangère à la section', [{ code: 'REFERENCE_UNKNOWN', detail: 'révision article invalide' }])
    }
    if (ligne.unit !== input.unit) {
      throw new ErreurGamme('unité OF incompatible avec la révision article', [{ code: 'UNIT_UNKNOWN', detail: `${input.unit} ≠ ${ligne.unit}` }])
    }
  }
  const result = await client.query<{ id: string; state: string; lock_version: number }>(
    `INSERT INTO work_order (section_id, quantity, unit, due_at, article_revision_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, state, lock_version`,
    [sectionId, input.quantity, input.unit, input.dueAt ?? null, input.articleRevisionId ?? null],
  )
  const of = result.rows[0]!
  if (input.ref) {
    await client.query(
      `INSERT INTO work_order_external_ref (work_order_id, site_id, source, number, sequence, observed_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [of.id, siteId, input.ref.source, input.ref.number, input.ref.sequence ?? null, input.ref.observedAt],
    )
  }
  return { id: of.id, state: of.state as EtatOF, lockVersion: of.lock_version }
}

export async function creerOF(
  pool: Pool,
  sectionId: string,
  input: Parameters<typeof creerOFTx>[2],
): Promise<OFCreé> {
  return enTransaction(pool, client => creerOFTx(client, sectionId, input))
}

export async function libererOFTx(
  client: PoolClient,
  ofId: string,
  instantane: InstantaneLiberation,
  options: { at?: Date } = {},
): Promise<ResultatLiberationOF> {
    const section = await client.query<{ section_id: string }>('SELECT section_id FROM work_order WHERE id = $1', [ofId])
    if (!section.rows[0]) throw new ErreurGamme(`OF ${ofId} introuvable`, [{ code: 'REFERENCE_UNKNOWN', detail: 'OF absent' }])
    await verrouillerPerimetreSections(client, [section.rows[0].section_id])
    const result = await client.query<{
      state: string
      quantity: string
      unit: string
      section_id: string
      article_revision_id: string | null
      routing_id: string | null
    }>(
      `SELECT state, quantity, unit, section_id, article_revision_id, routing_id
       FROM work_order WHERE id = $1 FOR UPDATE`,
      [ofId],
    )
    const courant = result.rows[0]
    if (!courant) throw new ErreurGamme(`OF ${ofId} introuvable`, [{ code: 'REFERENCE_UNKNOWN', detail: 'OF absent' }])

    const existantResult = await client.query<{
      id: string
      routing_id: string | null
      gamme_revision: string
      gamme_version: number
      quantity: string
      unit: string
      version_calcul: string
    }>(
      `SELECT id, routing_id, gamme_revision, gamme_version, quantity, unit, version_calcul
       FROM work_order_snapshot WHERE work_order_id = $1`,
      [ofId],
    )
    const existant = existantResult.rows[0]
    if (existant) {
      const identique = existant.routing_id === instantane.routingId &&
        existant.gamme_revision === instantane.gammeRevision &&
        existant.gamme_version === instantane.gammeVersion &&
        Number(existant.quantity) === instantane.quantite &&
        existant.unit === instantane.unite &&
        existant.version_calcul === instantane.versionCalcul
      if (!identique) throw new ErreurGamme('cet OF possède déjà un instantané différent')
      const operations = await client.query<{ operation_id: string }>(
        `SELECT operation_id FROM work_order_operation WHERE snapshot_id = $1 ORDER BY position`,
        [existant.id],
      )
      return { operationIds: operations.rows.map(operation => operation.operation_id), rejoue: true }
    }

    const validation = validerLiberation({ etat: courant.state as EtatOF }, instantane)
    if (!validation.ok) throw new ErreurGamme(validation.reason)
    if (!transitionAutorisee(courant.state as EtatOF, 'RELEASED')) {
      throw new ErreurGamme(`transition interdite depuis ${courant.state}`)
    }
    if (Number(courant.quantity) !== instantane.quantite || courant.unit !== instantane.unite) {
      throw new ErreurGamme('quantité ou unité différente de l’OF', [{ code: 'UNIT_UNKNOWN', detail: 'instantané incompatible avec l’OF' }])
    }

    const definition = await lireDefinitionGamme(client, instantane.routingId)
    if (definition.revisionCode !== instantane.gammeRevision || definition.revisionVersion !== instantane.gammeVersion) {
      throw new ErreurGamme('révision de gamme différente de celle demandée', [{ code: 'REFERENCE_UNKNOWN', detail: 'révision inattendue' }])
    }
    if (definition.unit !== courant.unit) {
      throw new ErreurGamme(`unité gamme ${definition.unit} incompatible avec OF ${courant.unit}`, [{ code: 'UNIT_UNKNOWN', detail: 'unité incompatible' }])
    }
    if (courant.article_revision_id && courant.article_revision_id !== definition.articleRevisionId) {
      throw new ErreurGamme('la révision article de l’OF diffère de la gamme', [{ code: 'REFERENCE_UNKNOWN', detail: 'révision article inattendue' }])
    }
    if (courant.routing_id && courant.routing_id !== instantane.routingId) {
      throw new ErreurGamme('une autre gamme est déjà associée à l’OF')
    }
    const revisionResult = await client.query<{ valid_from: Date | null; valid_to: Date | null }>(
      'SELECT valid_from, valid_to FROM article_revision WHERE id = $1',
      [definition.articleRevisionId],
    )
    const at = options.at ?? new Date()
    const validite = revisionResult.rows[0]!
    if ((validite.valid_from && at < validite.valid_from) || (validite.valid_to && at >= validite.valid_to)) {
      throw new ErreurGamme('révision article hors de son intervalle de validité', [{ code: 'INTERVAL_INVALID', detail: 'libération hors validité' }])
    }

    const referencesInvalides = await client.query<{ code: string; reference_id: string; kind: string }>(
      `SELECT rs.code, rss.slot_id AS reference_id, 'slot' AS kind
       FROM routing g
       JOIN routing_step rs ON rs.routing_id = g.id
       JOIN routing_step_slot rss ON rss.step_id = rs.id
       JOIN resource_slot sl ON sl.id = rss.slot_id
       JOIN resource r ON r.id = sl.resource_id
       WHERE g.id = $1 AND r.section_id <> $2
       UNION ALL
       SELECT rs.code, rsw.pool_id AS reference_id, 'pool' AS kind
       FROM routing g
       JOIN routing_step rs ON rs.routing_id = g.id
       JOIN routing_step_workforce rsw ON rsw.step_id = rs.id
       JOIN workforce_pool wp ON wp.id = rsw.pool_id
       WHERE g.id = $1 AND wp.section_id <> $2
         AND NOT EXISTS (
           SELECT 1 FROM workforce_pool_section wps
           WHERE wps.pool_id = wp.id AND wps.section_id = $2
         )`,
      [instantane.routingId, courant.section_id],
    )
    if (referencesInvalides.rows.length > 0) {
      const diagnostics: DiagnosticGamme[] = referencesInvalides.rows.map(ligne => ({
        code: 'REFERENCE_UNKNOWN',
        stepCode: ligne.code,
        detail: `${ligne.kind} ${ligne.reference_id} étranger à la section ${courant.section_id}`,
      }))
      throw new ErreurGamme('références de gamme hors section', diagnostics)
    }

    const snapshotResult = await client.query<{ id: string }>(
      `INSERT INTO work_order_snapshot (
         work_order_id, article_revision_id, routing_id, gamme_revision, gamme_version,
         quantity, unit, version_calcul
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        ofId,
        definition.articleRevisionId,
        definition.routingId,
        definition.revisionCode,
        definition.revisionVersion,
        instantane.quantite,
        instantane.unite,
        instantane.versionCalcul,
      ],
    )
    const snapshotId = snapshotResult.rows[0]!.id
    const routingStepsResult = await client.query<{ id: string; code: string }>(
      'SELECT id, code FROM routing_step WHERE routing_id = $1',
      [definition.routingId],
    )
    const routingStepIds = new Map(routingStepsResult.rows.map(step => [step.code, step.id]))
    const operationIds = new Map<string, string>()
    const orderedOperationIds: string[] = []

    for (const step of definition.steps) {
      const duration = chargeEtapeGamme(instantane.quantite, step)
      if (typeof duration !== 'number') {
        throw new ErreurGamme(`charge invalide pour ${step.code}: ${duration}`, [{ code: 'INVALID_DURATION', stepCode: step.code, detail: duration }])
      }
      if (duration <= 0) {
        throw new ErreurGamme(`charge nulle pour ${step.code}`, [{ code: 'INVALID_DURATION', stepCode: step.code, detail: 'charge positive requise' }])
      }
      const operationId = crypto.randomUUID()
      operationIds.set(step.code, operationId)
      orderedOperationIds.push(operationId)
      await client.query(
        `INSERT INTO operation_identity (id, kind, section_id, work_order_id)
         VALUES ($1, 'STANDARD', $2, $3)`,
        [operationId, courant.section_id, ofId],
      )
      await client.query(
        `INSERT INTO work_order_operation (
           operation_id, snapshot_id, work_order_id, routing_step_id, code, position,
           quantity, quantity_reference, quantity_unit, raw_time_seconds, raw_time_unit,
           setup_seconds, startup_seconds, efficiency_ratio, efficiency_unit,
           duration_seconds, interruptible, pause_rule, setup_key, version_calcul
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
        [
          operationId,
          snapshotId,
          ofId,
          routingStepIds.get(step.code)!,
          step.code,
          step.position,
          instantane.quantite,
          step.quantityReference,
          step.quantityUnit,
          step.rawTimeSeconds,
          step.rawTimeUnit,
          step.setupSeconds,
          step.startupSeconds,
          step.efficiencyRatio,
          step.efficiencyUnit,
          duration,
          step.interruptible,
          step.pauseRule,
          step.setupKey ?? null,
          instantane.versionCalcul,
        ],
      )
      await client.query('INSERT INTO work_order_operation_state (operation_id) VALUES ($1)', [operationId])
      for (const slotId of step.slotIds) {
        await client.query('INSERT INTO work_order_operation_slot (operation_id, slot_id) VALUES ($1, $2)', [operationId, slotId])
      }
      for (const besoin of step.workforce) {
        await client.query(
          `INSERT INTO work_order_operation_workforce (operation_id, pool_id, setup_count, startup_count, run_count)
           VALUES ($1, $2, $3, $4, $5)`,
          [operationId, besoin.poolId, besoin.setup, besoin.startup, besoin.run],
        )
      }
    }

    for (const step of definition.steps) {
      const operationId = operationIds.get(step.code)!
      for (const predecesseur of step.predecessors) {
        const predecessorOperationId = operationIds.get(predecesseur.code)
        if (!predecessorOperationId) throw new ErreurGamme(`prédécesseur ${predecesseur.code} non figé`)
        await client.query(
          `INSERT INTO work_order_operation_predecessor (
             operation_id, predecessor_operation_id, snapshot_id, delay_seconds, delay_unit, max_delay_seconds
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [operationId, predecessorOperationId, snapshotId, predecesseur.delaySeconds, predecesseur.delayUnit, predecesseur.maxDelaySeconds ?? null],
        )
      }
    }

    await client.query('UPDATE work_order_snapshot SET sealed = TRUE WHERE id = $1', [snapshotId])
    await client.query(
      `UPDATE work_order SET state = 'RELEASED', article_revision_id = $2, routing_id = $3 WHERE id = $1`,
      [ofId, definition.articleRevisionId, definition.routingId],
    )
  return { operationIds: orderedOperationIds, rejoue: false }
}

export async function libererOF(
  pool: Pool,
  ofId: string,
  instantane: InstantaneLiberation,
  options: { at?: Date } = {},
): Promise<ResultatLiberationOF> {
  return enTransaction(pool, client => libererOFTx(client, ofId, instantane, options))
}

export async function transitionOF(pool: Pool, ofId: string, vers: EtatOF): Promise<void> {
  await enTransaction(pool, async client => {
    const section = await client.query<{ section_id: string }>('SELECT section_id FROM work_order WHERE id = $1', [ofId])
    if (!section.rows[0]) throw new Error(`OF ${ofId} introuvable`)
    await verrouillerPerimetreSections(client, [section.rows[0].section_id])
    const result = await client.query<{ state: string }>('SELECT state FROM work_order WHERE id = $1 FOR UPDATE', [ofId])
    const courant = result.rows[0]
    if (!courant) throw new Error(`OF ${ofId} introuvable`)
    if (!transitionAutorisee(courant.state as EtatOF, vers)) {
      throw new Error(`transition interdite : ${courant.state} → ${vers}`)
    }
    await client.query(
      'UPDATE work_order SET state = $2, closed_at = CASE WHEN $2 = $3 THEN now() ELSE closed_at END WHERE id = $1',
      [ofId, vers, 'CLOSED'],
    )
    if (vers === 'CLOSED') {
      await client.query('UPDATE work_order_external_ref SET active = FALSE WHERE work_order_id = $1', [ofId])
    }
  })
}

export async function saisirAvancement(
  pool: Pool,
  ofId: string,
  saisie: { quantityConforme: number; resteAFaire?: number; at: Date; motive: string },
): Promise<void> {
  if (!Number.isFinite(saisie.quantityConforme) || saisie.quantityConforme < 0 ||
    (saisie.resteAFaire !== undefined && (!Number.isInteger(saisie.resteAFaire) || saisie.resteAFaire < 0)) ||
    !saisie.motive.trim()) {
    throw new ErreurGamme('avancement invalide')
  }
  await enTransaction(pool, async client => {
    const section = await client.query<{ section_id: string }>('SELECT section_id FROM work_order WHERE id = $1', [ofId])
    if (!section.rows[0]) throw new ErreurGamme(`OF ${ofId} introuvable`)
    await verrouillerPerimetreSections(client, [section.rows[0].section_id])
    await client.query(
      `INSERT INTO work_order_progress (work_order_id, quantity_conforme, reste_a_faire, at, motive)
       VALUES ($1, $2, $3, $4, $5)`,
      [ofId, saisie.quantityConforme, saisie.resteAFaire ?? null, saisie.at, saisie.motive],
    )
  })
}

export interface SaisieAvancementOperation {
  quantityConforme: number
  resteAFaire?: number
  at: Date
  motive: string
  completedPhases?: ('setup' | 'startup' | 'run')[]
  occupied?: boolean
  occupancyCertain?: boolean
  workStartedAt?: Date
  openWindows?: { from: Date; to: Date }[]
  remainingOrigin?: string
  computedRemainingSeconds?: number
}

export async function saisirAvancementOperationTx(
  client: PoolClient,
  operationId: string,
  saisie: SaisieAvancementOperation,
): Promise<number> {
  if (!Number.isFinite(saisie.quantityConforme) || saisie.quantityConforme < 0 ||
    (saisie.resteAFaire !== undefined && (!Number.isInteger(saisie.resteAFaire) || saisie.resteAFaire < 0)) ||
    !saisie.motive.trim() ||
    (saisie.openWindows ?? []).some(window => window.to <= window.from)) {
    throw new ErreurGamme('avancement invalide')
  }
  const section = await client.query<{ section_id: string }>(
    'SELECT section_id FROM operation_identity WHERE id = $1 AND kind = $2',
    [operationId, 'STANDARD'],
  )
  if (!section.rows[0]) throw new ErreurGamme(`opération ${operationId} introuvable ou historique incomplet`)
  await verrouillerPerimetreSections(client, [section.rows[0].section_id])
  const operation = await client.query<{ work_order_id: string }>(
    'SELECT work_order_id FROM operation_identity WHERE id = $1 AND kind = $2 FOR UPDATE',
    [operationId, 'STANDARD'],
  )
  const ligne = operation.rows[0]
  if (!ligne) throw new ErreurGamme(`opération ${operationId} introuvable ou historique incomplet`)
  const etat = await client.query<{ state: string }>(
    'SELECT state FROM work_order_operation_state WHERE operation_id = $1 FOR UPDATE',
    [operationId],
  )
  if (etat.rows[0]?.state === 'COMPLETED') {
    throw new ErreurGamme(`opération ${operationId} terminée : avancement en ajout seul`)
  }
  await client.query(
    `INSERT INTO work_order_progress (
       work_order_id, operation_id, quantity_conforme, reste_a_faire, at, motive,
       completed_phases, occupied, occupancy_certain, work_started_at, open_windows,
       remaining_origin, computed_remaining_seconds
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      ligne.work_order_id,
      operationId,
      saisie.quantityConforme,
      saisie.resteAFaire ?? null,
      saisie.at,
      saisie.motive,
      saisie.completedPhases ?? [],
      saisie.occupied ?? null,
      saisie.occupancyCertain ?? null,
      saisie.workStartedAt ?? null,
      saisie.openWindows
        ? JSON.stringify(saisie.openWindows.map(window => ({ from: window.from.toISOString(), to: window.to.toISOString() })))
        : null,
      saisie.remainingOrigin ?? null,
      saisie.computedRemainingSeconds ?? null,
    ],
  )
  const startedAt = saisie.workStartedAt ?? saisie.at
  const updated = await client.query<{ lock_version: number }>(
    `INSERT INTO work_order_operation_state (operation_id, state, remaining_seconds, started_at, updated_at)
     VALUES ($1, 'IN_PROGRESS', $2, $3, $4)
     ON CONFLICT (operation_id) DO UPDATE SET
       state = 'IN_PROGRESS', remaining_seconds = EXCLUDED.remaining_seconds,
       started_at = COALESCE(work_order_operation_state.started_at, EXCLUDED.started_at),
       updated_at = EXCLUDED.updated_at,
       lock_version = work_order_operation_state.lock_version + 1
     RETURNING lock_version`,
    [operationId, saisie.computedRemainingSeconds ?? saisie.resteAFaire ?? null, startedAt, saisie.at],
  )
  return updated.rows[0]!.lock_version
}

export async function saisirAvancementOperation(
  pool: Pool,
  operationId: string,
  saisie: SaisieAvancementOperation,
): Promise<number> {
  return enTransaction(pool, client => saisirAvancementOperationTx(client, operationId, saisie))
}

export async function projectionOF(client: PoolClient, sectionId: string) {
  const result = await client.query(
    `SELECT w.id, w.state, w.quantity, w.unit, w.due_at, w.created_at,
            (SELECT json_agg(json_build_object('source', e.source, 'number', e.number, 'sequence', e.sequence))
               FROM work_order_external_ref e WHERE e.work_order_id = w.id) AS refs,
            (SELECT json_build_object('gammeRevision', s.gamme_revision, 'gammeVersion', s.gamme_version, 'versionCalcul', s.version_calcul)
               FROM work_order_snapshot s WHERE s.work_order_id = w.id) AS snapshot
     FROM work_order w WHERE w.section_id = $1 ORDER BY w.created_at`,
    [sectionId],
  )
  return result.rows
}

export interface DiagnosticProjectionOperation {
  code: string
  orderId: string
  operationId?: string
  stepCode?: string
  detail: string
}

export interface OperationSectionLue {
  operationId: string
  orderId: string
  orderState: EtatOF
  operationState: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED'
  code: string
  position: number
  durationSeconds: number
  remainingSeconds: number
  interruptible: boolean
  pauseRule: 'AUCUNE' | 'PAUSES_EXCLUES'
  setupKey?: string
  setupSeconds: number
  startupSeconds: number
  runSeconds: number
  slotIds: string[]
  workforcePhases: { poolId: string; setup: number; startup: number; run: number }[]
  predecessors: { id: string; delaySeconds: number; maxDelaySeconds?: number; completedAt: Date | null }[]
  startedAt: Date | null
  completedAt: Date | null
  createdAt: Date
  dueAt: Date | null
}

export interface ProjectionOperationsSection {
  orders: { id: string; state: EtatOF; snapshotId: string | null }[]
  operations: OperationSectionLue[]
  operationOrderIds: Record<string, string>
  diagnostics: DiagnosticProjectionOperation[]
}

const ETATS_ACTIFS = `w.state IN ('RELEASED', 'IN_PROGRESS')`
const ETATS_HISTORISEES = `w.state IN ('RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CLOSED', 'ARCHIVED')`

function grouperParOperation<T extends { operation_id: string }>(rows: T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>()
  for (const row of rows) {
    const group = grouped.get(row.operation_id) ?? []
    group.push(row)
    grouped.set(row.operation_id, group)
  }
  return grouped
}

export async function lireProjectionOperations(
  client: PoolClient,
  sectionId: string,
  options: { includeCompleted?: boolean } = {},
): Promise<ProjectionOperationsSection> {
  const includeCompleted = options.includeCompleted === true
  const filtreEtat = includeCompleted ? ETATS_HISTORISEES : ETATS_ACTIFS
  const ordersResult = await client.query<{ id: string; state: string; snapshot_id: string | null }>(
    `SELECT w.id, w.state, s.id AS snapshot_id
     FROM work_order w LEFT JOIN work_order_snapshot s ON s.work_order_id = w.id
     WHERE w.section_id = $1 AND ${filtreEtat} ORDER BY w.created_at, w.id`,
    [sectionId],
  )
  const operationsResult = await client.query<{
    operation_id: string
    order_id: string
    order_state: string
    operation_state: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED'
    code: string
    position: number
    duration_seconds: number
    remaining_seconds: number | null
    progress_remaining_seconds: number | null
    interruptible: boolean
    pause_rule: 'AUCUNE' | 'PAUSES_EXCLUES'
    setup_key: string | null
    setup_seconds: string
    startup_seconds: string
    run_seconds: number
    started_at: Date | null
    completed_at: Date | null
    created_at: Date
    due_at: Date | null
  }>(
    `SELECT i.id AS operation_id, w.id AS order_id, w.state AS order_state,
            COALESCE(os.state, 'PENDING') AS operation_state,
            o.code, o.position, o.duration_seconds, os.remaining_seconds,
            progress.reste_a_faire AS progress_remaining_seconds,
            o.interruptible, o.pause_rule, o.setup_key, o.setup_seconds, o.startup_seconds,
            (o.duration_seconds - o.setup_seconds - o.startup_seconds)::int AS run_seconds,
            os.started_at, os.completed_at, w.created_at, w.due_at
     FROM work_order w
     JOIN operation_identity i ON i.work_order_id = w.id AND i.kind = 'STANDARD'
     JOIN work_order_operation o ON o.operation_id = i.id
     LEFT JOIN work_order_operation_state os ON os.operation_id = i.id
     LEFT JOIN LATERAL (
       SELECT p.reste_a_faire FROM work_order_progress p
       WHERE p.operation_id = i.id ORDER BY p.at DESC, p.id DESC LIMIT 1
     ) progress ON TRUE
     WHERE w.section_id = $1 AND ${filtreEtat}
       ${includeCompleted ? '' : `AND COALESCE(os.state, 'PENDING') <> 'COMPLETED'`}
     ORDER BY w.created_at, w.id, o.position`,
    [sectionId],
  )
  const frozenOperationsResult = await client.query<{ operation_id: string; order_id: string }>(
    `SELECT i.id AS operation_id, w.id AS order_id
     FROM work_order w
     JOIN operation_identity i ON i.work_order_id = w.id AND i.kind = 'STANDARD'
     JOIN work_order_operation o ON o.operation_id = i.id
     WHERE w.section_id = $1 AND ${filtreEtat}
     ORDER BY w.created_at, w.id, o.position`,
    [sectionId],
  )
  const operationIds = operationsResult.rows.map(row => row.operation_id)
  const slotsResult = operationIds.length === 0
    ? { rows: [] as { operation_id: string; slot_id: string }[] }
    : await client.query<{ operation_id: string; slot_id: string }>(
        'SELECT operation_id, slot_id FROM work_order_operation_slot WHERE operation_id = ANY($1::uuid[]) ORDER BY slot_id',
        [operationIds],
      )
  const workforceResult = operationIds.length === 0
    ? { rows: [] as { operation_id: string; pool_id: string; setup_count: number; startup_count: number; run_count: number }[] }
    : await client.query<{ operation_id: string; pool_id: string; setup_count: number; startup_count: number; run_count: number }>(
        `SELECT operation_id, pool_id, setup_count, startup_count, run_count
         FROM work_order_operation_workforce WHERE operation_id = ANY($1::uuid[]) ORDER BY pool_id`,
        [operationIds],
      )
  const predecessorsResult = operationIds.length === 0
    ? { rows: [] as { operation_id: string; predecessor_operation_id: string; delay_seconds: number; max_delay_seconds: number | null; completed_at: Date | null }[] }
    : await client.query<{ operation_id: string; predecessor_operation_id: string; delay_seconds: number; max_delay_seconds: number | null; completed_at: Date | null }>(
        `SELECT link.operation_id, link.predecessor_operation_id, link.delay_seconds, link.max_delay_seconds, pred.completed_at
         FROM work_order_operation_predecessor link
         LEFT JOIN work_order_operation_state pred ON pred.operation_id = link.predecessor_operation_id
         JOIN work_order_operation pred_operation ON pred_operation.operation_id = link.predecessor_operation_id
         WHERE link.operation_id = ANY($1::uuid[]) ORDER BY pred_operation.position`,
        [operationIds],
      )
  const legacyResult = await client.query<{ operation_id: string; order_id: string; diagnostic: string }>(
    `SELECT i.id AS operation_id, i.work_order_id AS order_id, i.diagnostic
     FROM operation_identity i JOIN work_order w ON w.id = i.work_order_id
     WHERE i.section_id = $1 AND i.kind = 'LEGACY' AND ${filtreEtat}`,
    [sectionId],
  )

  const diagnostics: DiagnosticProjectionOperation[] = []
  const operationOrderIds = new Map<string, string>()
  const operationIdsParOF = new Map<string, number>()
  for (const row of frozenOperationsResult.rows) {
    operationOrderIds.set(row.operation_id, row.order_id)
    operationIdsParOF.set(row.order_id, (operationIdsParOF.get(row.order_id) ?? 0) + 1)
  }
  for (const order of ordersResult.rows) {
    if (!order.snapshot_id || (operationIdsParOF.get(order.id) ?? 0) === 0) {
      diagnostics.push({
        code: 'GAMME_ABSENTE',
        orderId: order.id,
        detail: 'aucune opération figée ne correspond à cet OF libéré',
      })
    }
  }
  for (const legacy of legacyResult.rows) {
    diagnostics.push({
      code: 'OPERATION_INCOMPLETE',
      orderId: legacy.order_id,
      operationId: legacy.operation_id,
      detail: legacy.diagnostic,
    })
  }

  const slotsByOperation = grouperParOperation(slotsResult.rows)
  const workforceByOperation = grouperParOperation(workforceResult.rows)
  const predecessorsByOperation = grouperParOperation(predecessorsResult.rows)
  const operations = operationsResult.rows.map(row => {
    const slotIds = (slotsByOperation.get(row.operation_id) ?? []).map(slot => slot.slot_id)
    if (slotIds.length === 0) {
      diagnostics.push({
        code: 'SLOT_ABSENT',
        orderId: row.order_id,
        operationId: row.operation_id,
        stepCode: row.code,
        detail: 'aucun slot éligible figé pour cette opération',
      })
    }
    return {
      operationId: row.operation_id,
      orderId: row.order_id,
      orderState: row.order_state as EtatOF,
      operationState: row.operation_state,
      code: row.code,
      position: row.position,
      durationSeconds: row.duration_seconds,
      remainingSeconds: row.remaining_seconds ?? row.progress_remaining_seconds ?? row.duration_seconds,
      interruptible: row.interruptible,
      pauseRule: row.pause_rule,
      setupKey: row.setup_key ?? undefined,
      setupSeconds: Number(row.setup_seconds),
      startupSeconds: Number(row.startup_seconds),
      runSeconds: row.run_seconds,
      slotIds,
      workforcePhases: (workforceByOperation.get(row.operation_id) ?? []).map(besoin => ({
        poolId: besoin.pool_id,
        setup: besoin.setup_count,
        startup: besoin.startup_count,
        run: besoin.run_count,
      })),
      predecessors: (predecessorsByOperation.get(row.operation_id) ?? []).map(link => ({
        id: link.predecessor_operation_id,
        delaySeconds: link.delay_seconds,
        maxDelaySeconds: link.max_delay_seconds ?? undefined,
        completedAt: link.completed_at,
      })),
      startedAt: row.started_at,
      completedAt: row.completed_at,
      createdAt: row.created_at,
      dueAt: row.due_at,
    }
  })
  return {
    orders: ordersResult.rows.map(order => ({ id: order.id, state: order.state as EtatOF, snapshotId: order.snapshot_id })),
    operations,
    operationOrderIds: Object.fromEntries(operationOrderIds),
    diagnostics,
  }
}

export async function diagnosticsOperationsNonEngageables(
  client: PoolClient,
  operationIds: string[],
  workOrderIds: string[] = [],
): Promise<DiagnosticProjectionOperation[]> {
  const diagnostics: DiagnosticProjectionOperation[] = []
  if (operationIds.length > 0) {
    const result = await client.query<{
      operation_id: string
      order_id: string
      order_state: string
      kind: string
      identity_diagnostic: string | null
      detail_present: boolean
      operation_state: string
      slot_count: number
    }>(
      `SELECT i.id AS operation_id, i.work_order_id AS order_id, w.state AS order_state,
              i.kind, i.diagnostic AS identity_diagnostic,
              (o.operation_id IS NOT NULL) AS detail_present,
              COALESCE(os.state, 'PENDING') AS operation_state,
              (SELECT count(*) FROM work_order_operation_slot sl WHERE sl.operation_id = i.id) AS slot_count
       FROM operation_identity i
       JOIN work_order w ON w.id = i.work_order_id
       LEFT JOIN work_order_operation o ON o.operation_id = i.id
       LEFT JOIN work_order_operation_state os ON os.operation_id = i.id
       WHERE i.id = ANY($1::uuid[])`,
      [operationIds],
    )
    const trouves = new Set(result.rows.map(row => row.operation_id))
    for (const operationId of operationIds) {
      if (!trouves.has(operationId)) {
        diagnostics.push({ code: 'OPERATION_INCOMPLETE', orderId: '', operationId, detail: 'opération absente du référentiel' })
      }
    }
    for (const row of result.rows) {
      if (row.kind !== 'STANDARD' || !row.detail_present || row.slot_count === 0 || row.operation_state === 'COMPLETED' || !['RELEASED', 'IN_PROGRESS'].includes(row.order_state)) {
        diagnostics.push({
          code: 'OPERATION_INCOMPLETE',
          orderId: row.order_id,
          operationId: row.operation_id,
          detail: row.identity_diagnostic ?? 'opération non figée, terminée, sans slot ou OF non libéré',
        })
      }
    }
  }
  if (workOrderIds.length > 0) {
    const result = await client.query<{
      id: string
      state: string
      snapshot_id: string | null
      operation_count: number
      incomplete_count: number
      slot_missing_count: number
    }>(
      `SELECT w.id, w.state, s.id AS snapshot_id,
              count(o.operation_id)::int AS operation_count,
              (count(i.id) FILTER (WHERE i.kind = 'LEGACY' OR o.operation_id IS NULL))::int AS incomplete_count,
              (count(DISTINCT i.id) FILTER (
                WHERE o.operation_id IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM work_order_operation_slot sl WHERE sl.operation_id = i.id
                )
              ))::int AS slot_missing_count
       FROM work_order w
       LEFT JOIN work_order_snapshot s ON s.work_order_id = w.id
       LEFT JOIN operation_identity i ON i.work_order_id = w.id
       LEFT JOIN work_order_operation o ON o.operation_id = i.id
       WHERE w.id = ANY($1::uuid[])
       GROUP BY w.id, w.state, s.id`,
      [workOrderIds],
    )
    const trouves = new Set(result.rows.map(row => row.id))
    for (const orderId of workOrderIds) {
      if (!trouves.has(orderId)) diagnostics.push({ code: 'GAMME_ABSENTE', orderId, detail: 'OF absent du référentiel' })
    }
    for (const row of result.rows) {
      if (!row.snapshot_id || row.operation_count === 0 || !['RELEASED', 'IN_PROGRESS'].includes(row.state)) {
        diagnostics.push({ code: 'GAMME_ABSENTE', orderId: row.id, detail: 'OF sans opérations figées ou non libéré' })
      } else if (row.incomplete_count > 0 || row.slot_missing_count > 0) {
        diagnostics.push({ code: 'OPERATION_INCOMPLETE', orderId: row.id, detail: 'au moins une opération de l’OF est incomplète ou sans slot' })
      }
    }
  }
  return diagnostics
}
