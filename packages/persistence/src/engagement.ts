// Prévisualisation et engagement transactionnel des simulations (MES-013).
// Sélection d'OF entiers, recomposition du plan, jeton lié aux versions, puis
// application dans une seule transaction : idempotence, verrous, revalidation,
// audit et outbox (REQ-GANTT-005, cas SEL-01 et TX-01).

import {
  recomposerPlanSelection,
  verifierPlan,
  VERSION_REGLE_CHARGE,
  type ContextePlanification,
  type PlanSegment,
} from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { enTransaction } from './db.js'
import { assurerResultatSimulationEngageable, contexteDomainDepuisPhotographie, relirePhotographieSimulationDansTransaction, type ContextePhotographie } from './photographie.js'
import {
  absolu,
  appendAudit,
  appendOutbox,
  controlerDroit,
  controlerOperationsEngageables,
  enregistrerRecu,
  ErreurCommandePlanning,
  lireExceptionsChevauchantes,
  lireSegmentsActifs,
  lireVerrousActifs,
  preparerContexte,
  relatif,
  tracerRefus,
  traduireErreurPg,
  versDto,
  verifierRecu,
  verrouillerSection,
  type SegmentCommande,
  type SegmentEntree,
  type TraceRefus,
} from './planning.js'
import { lireSimulation, transitionSimulation } from './simulations.js'

// ---------------------------------------------------------------------------
// Types exposés.
// ---------------------------------------------------------------------------

export interface CommandePreviewSimulation {
  simulationId: string
  acteurId: string
  correlationId: string
  workOrderIds: string[]
  /** Segments proposés par le résultat de simulation, projetés au format domaine. */
  segmentsProposes: SegmentEntree[]
  contexte?: ContextePlanification
}

export interface ResultatPreviewSimulation {
  previewToken: string
  workOrderIds: string[]
  planVersion: number
  modifications: number
  exclusions: { workOrderId: string; reason: string }[]
  segments: SegmentCommande[]
}

export interface CommandeApplicationSimulation {
  simulationId: string
  acteurId: string
  correlationId: string
  cleIdempotence: string
  workOrderIds: string[]
  previewToken: string
  motif: string
  contexte?: ContextePlanification
}

export interface ResultatApplicationSimulation {
  version: number
  appliedWorkOrderIds: string[]
  correlationId: string
  rejoue: boolean
}

interface PreviewRow {
  id: string
  simulation_id: string
  token: string
  work_order_ids: unknown
  plan_version_id: string
  plan_version_number: number
  input_fingerprint: string
  summary: unknown
  created_at: Date
  consumed_at: Date | null
}

/** Résumé stocké dans le jeton de prévisualisation. */
interface ResumePreview {
  modifications: number
  exclusions: { workOrderId: string; reason: string }[]
  workOrderIds: string[]
  segmentsRecomposes: SegmentCommande[]
}

export function controlerRegleChargeSimulation(payload: unknown): void {
  const version = (payload as { engine?: { chargeRule?: unknown } } | null)?.engine?.chargeRule
  if (version !== VERSION_REGLE_CHARGE) {
    throw new ErreurCommandePlanning(
      'VERSION_STALE',
      `règle de charge obsolète ou absente ; un recalcul explicite avec ${VERSION_REGLE_CHARGE} est requis`,
    )
  }
  if ((payload as { snapshotVersion?: unknown } | null)?.snapshotVersion !== 2) {
    throw new ErreurCommandePlanning('VERSION_STALE', 'une photographie SNP-02 v2 et un recalcul explicite sont requis')
  }
}

async function controlerResultatCourantEngageable(client: PoolClient, simulationId: string, businessFingerprint: string | null): Promise<void> {
  if (!businessFingerprint) return
  const result = await client.query<{ payload: unknown; solver_status: string; state: string }>(
    `SELECT sr.payload, sr.solver_status, j.state
     FROM simulation_result sr JOIN job j ON j.id = sr.job_id
     WHERE j.simulation_id = $1
     ORDER BY sr.created_at DESC LIMIT 1`,
    [simulationId],
  )
  const row = result.rows[0]
  if (!row || row.state !== 'SUCCEEDED' || !['OPTIMAL', 'FEASIBLE'].includes(row.solver_status)) {
    throw new ErreurCommandePlanning('CONFLICT', 'aucun résultat industriel vérifié ne peut être engagé')
  }
  assurerResultatSimulationEngageable(row.payload)
}

// ---------------------------------------------------------------------------
// Prévisualisation : recomposition + revalidation + jeton lié aux versions.
// ---------------------------------------------------------------------------

/**
 * Prévisualise l'application d'une sélection d'OF entiers (REQ-GANTT-005.1-3).
 * Lecture seule sur les engagements : recompose le plan, revalide, retourne un
 * résumé et un jeton lié à la version courante du plan et à l'empreinte d'entrée.
 * Aucun jeton n'est délivré si le plan recomposé est invalide.
 */
export async function previsualiserApplicationSimulation(
  pool: Pool,
  c: CommandePreviewSimulation,
): Promise<ResultatPreviewSimulation> {
  return enTransaction(pool, async client => {
    const simulation = await lireSimulation(client, c.simulationId)
    if (!simulation) throw new ErreurCommandePlanning('NOT_FOUND', `simulation ${c.simulationId} introuvable`)
    if (simulation.cycle !== 'DRAFT') {
      throw new ErreurCommandePlanning('CONFLICT', `simulation ${c.simulationId} n'est plus en brouillon (${simulation.cycle})`)
    }

    await controlerDroit(client, c.acteurId, 'aps.read', simulation.sectionId)

    const entree = await client.query<{
      fingerprint: string
      payload: unknown
      business_fingerprint: string | null
    }>(
      `SELECT si.fingerprint, si.payload, si.business_fingerprint
       FROM simulation s JOIN simulation_input si ON si.id = s.input_id WHERE s.id = $1`,
      [c.simulationId],
    )
    controlerRegleChargeSimulation(entree.rows[0]?.payload)
    let photographie: ContextePhotographie | undefined
    if (entree.rows[0]?.business_fingerprint) {
      await controlerResultatCourantEngageable(client, c.simulationId, entree.rows[0].business_fingerprint)
      const relecture = await relirePhotographieSimulationDansTransaction(client, c.simulationId)
      const orderIds = new Set(relecture.originale.workOrders.map(order => order.id))
      if (c.workOrderIds.some(orderId => !orderIds.has(orderId))) {
        throw new ErreurCommandePlanning('FORBIDDEN', 'sélection hors du périmètre de la photographie')
      }
      photographie = contexteDomainDepuisPhotographie(relecture.courante.input)
    }
    const inputFingerprint = entree.rows[0]?.fingerprint ?? ''

    const courante = await verrouillerSection(client, simulation.sectionId)
    if (!courante) throw new ErreurCommandePlanning('NOT_FOUND', 'aucun plan engagé sur cette section')

    const contexteInitial = photographie?.contexte ?? c.contexte
    if (!contexteInitial) throw new ErreurCommandePlanning('INVALID_CONTENT', 'contexte historique absent')
    const origine = contexteInitial.origineUtcMs
    const actifs = photographie?.segmentsActifs ?? await lireSegmentsActifs(client, simulation.sectionId, origine)
    const verrous = photographie ? [] : await lireVerrousActifs(client, simulation.sectionId, origine)

    const proposes: PlanSegment[] = c.segmentsProposes.map(s => ({
      operationId: s.operationId,
      slotId: s.slotId,
      start: relatif(origine, s.startAt),
      end: relatif(origine, s.endAt),
    }))
    await controlerOperationsEngageables(client, proposes.map(segment => segment.operationId), c.workOrderIds)

    const exceptions = photographie ? [] : await lireExceptionsChevauchantes(
      client,
      [...new Set([...actifs, ...proposes].map(s => s.slotId))],
      origine,
      origine + contexteInitial.horizonSeconds * 1000,
    )
    const contexte = photographie?.contexte ?? preparerContexte(contexteInitial, exceptions, verrous)

    const resultat = recomposerPlanSelection(contexte, actifs, proposes, c.workOrderIds)
    if (!resultat.ok) {
      throw new ErreurCommandePlanning('CONFLICT', 'plan recomposé invalide : la sélection est refusée', resultat.violations)
    }

    const token = crypto.randomUUID()
    const tousSegmentsDto = resultat.segments.map(s => versDto(origine, s))
    const segmentsDto = tousSegmentsDto.filter(segment => !photographie?.externalOperationIds.has(segment.operationId))
    const resume: ResumePreview = {
      modifications: resultat.modifications.length,
      exclusions: resultat.exclusions,
      workOrderIds: c.workOrderIds,
      segmentsRecomposes: tousSegmentsDto,
    }

    await client.query(
      `INSERT INTO simulation_preview
         (simulation_id, token, work_order_ids, plan_version_id, plan_version_number, input_fingerprint, summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        c.simulationId,
        token,
        JSON.stringify(c.workOrderIds),
        courante.id,
        courante.version,
        inputFingerprint,
        JSON.stringify(resume),
      ],
    )

    return {
      previewToken: token,
      workOrderIds: c.workOrderIds,
      planVersion: courante.version,
      modifications: resultat.modifications.length,
      exclusions: resultat.exclusions,
      segments: segmentsDto,
    }
  })
}

// ---------------------------------------------------------------------------
// Application : une seule transaction, tout ou rien (REQ-GANTT-005.4-6).
// ---------------------------------------------------------------------------

/**
 * Applique une sélection prévisualisée dans une seule transaction (REQ-GANTT-005).
 *
 * Ordre stable des verrous : simulation, section, version de plan. Contrôles dans
 * la transaction : idempotence, droits, cycle de la simulation, jeton de
 * prévisualisation (sélection exacte, version, empreinte), revalidation du plan
 * recomposé sur l'état relu. Au premier conflit, tout est annulé (409/412).
 * Un nouvel essai identique restitue le résultat initial (reçu d'idempotence).
 */
export async function appliquerSimulation(
  pool: Pool,
  c: CommandeApplicationSimulation,
): Promise<ResultatApplicationSimulation> {
  const trace: TraceRefus = {
    acteurId: c.acteurId,
    action: 'simulation.applied',
    entity: 'simulation',
    entityId: c.simulationId,
    scope: `simulation:${c.simulationId}`,
    correlationId: c.correlationId,
  }
  try {
    return await enTransaction(pool, async client => {
      const contenu = {
        simulationId: c.simulationId,
        workOrderIds: [...c.workOrderIds].sort(),
        previewToken: c.previewToken,
        motif: c.motif,
      }
      const rejeu = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'simulation.apply', contenu)
      if (rejeu) return { ...(rejeu as Omit<ResultatApplicationSimulation, 'rejoue'>), rejoue: true }

      // Verrou de la simulation d'abord (ordre stable), puis contrôle du cycle.
      const simRow = await client.query<{ id: string; section_id: string; cycle: string; input_id: string }>(
        'SELECT id, section_id, cycle, input_id FROM simulation WHERE id = $1 FOR UPDATE',
        [c.simulationId],
      )
      const simulation = simRow.rows[0]
      if (!simulation) throw new ErreurCommandePlanning('NOT_FOUND', `simulation ${c.simulationId} introuvable`)
      if (simulation.cycle !== 'DRAFT') {
        throw new ErreurCommandePlanning('CONFLICT', `simulation déjà consommée (${simulation.cycle})`)
      }

      await controlerDroit(client, c.acteurId, 'aps.apply', simulation.section_id)

      // Re-contrôle d'idempotence après acquisition des verrous.
      const rejeuApresVerrou = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'simulation.apply', contenu)
      if (rejeuApresVerrou) return { ...(rejeuApresVerrou as Omit<ResultatApplicationSimulation, 'rejoue'>), rejoue: true }

      // Verrou de section et de version courante.
      const courante = await verrouillerSection(client, simulation.section_id)
      if (!courante) throw new ErreurCommandePlanning('NOT_FOUND', 'aucun plan engagé sur cette section')

      // Vérification du jeton de prévisualisation : sélection exacte, version, empreinte.
      const preview = await client.query<PreviewRow>(
        'SELECT * FROM simulation_preview WHERE token = $1 AND simulation_id = $2 FOR UPDATE',
        [c.previewToken, c.simulationId],
      )
      const jeton = preview.rows[0]
      if (!jeton) throw new ErreurCommandePlanning('NOT_FOUND', 'jeton de prévisualisation introuvable')
      if (jeton.consumed_at) throw new ErreurCommandePlanning('CONFLICT', 'jeton de prévisualisation déjà consommé')

      const selectionJeton = (jeton.work_order_ids as string[]).slice().sort()
      const selectionDemandee = [...c.workOrderIds].sort()
      if (JSON.stringify(selectionJeton) !== JSON.stringify(selectionDemandee)) {
        throw new ErreurCommandePlanning('CONFLICT', 'la sélection diffère de celle prévisualisée : nouvelle prévisualisation requise')
      }
      if (jeton.plan_version_number !== courante.version) {
        throw new ErreurCommandePlanning('VERSION_STALE', `version prévisualisée ${jeton.plan_version_number}, version courante ${courante.version}`)
      }

      const entree = await client.query<{
        fingerprint: string
        payload: unknown
        business_fingerprint: string | null
      }>(
        'SELECT fingerprint, payload, business_fingerprint FROM simulation_input WHERE id = $1',
        [simulation.input_id],
      )
      controlerRegleChargeSimulation(entree.rows[0]?.payload)
      let photographie: ContextePhotographie | undefined
      if (entree.rows[0]?.business_fingerprint) {
        await controlerResultatCourantEngageable(client, c.simulationId, entree.rows[0].business_fingerprint)
        const relecture = await relirePhotographieSimulationDansTransaction(client, c.simulationId)
        const orderIds = new Set(relecture.originale.workOrders.map(order => order.id))
        if (c.workOrderIds.some(orderId => !orderIds.has(orderId))) {
          throw new ErreurCommandePlanning('FORBIDDEN', 'sélection hors du périmètre de la photographie')
        }
        photographie = contexteDomainDepuisPhotographie(relecture.courante.input)
      }
      if (entree.rows[0] && jeton.input_fingerprint !== entree.rows[0].fingerprint) {
        throw new ErreurCommandePlanning('VERSION_STALE', 'empreinte d’entrée modifiée depuis la prévisualisation')
      }

      const contexteInitial = photographie?.contexte ?? c.contexte
      if (!contexteInitial) throw new ErreurCommandePlanning('INVALID_CONTENT', 'contexte historique absent')
      const origine = contexteInitial.origineUtcMs
      const actifs = photographie?.segmentsActifs ?? await lireSegmentsActifs(client, simulation.section_id, origine)
      const verrous = photographie ? [] : await lireVerrousActifs(client, simulation.section_id, origine)

      const resume = jeton.summary as ResumePreview
      const segmentsRecomposes: PlanSegment[] = resume.segmentsRecomposes.map(s => ({
        operationId: s.operationId,
        slotId: s.slotId,
        start: relatif(origine, new Date(s.startAt)),
        end: relatif(origine, new Date(s.endAt)),
      }))
      const segmentsSection = segmentsRecomposes.filter(segment => !photographie?.externalOperationIds.has(segment.operationId))
      await controlerOperationsEngageables(
        client,
        segmentsSection.map(segment => segment.operationId),
        c.workOrderIds,
      )

      const exceptions = photographie ? [] : await lireExceptionsChevauchantes(
        client,
        [...new Set(segmentsRecomposes.map(s => s.slotId))],
        origine,
        origine + contexteInitial.horizonSeconds * 1000,
      )
      const contexte = photographie?.contexte ?? preparerContexte(contexteInitial, exceptions, verrous)

      const verification = verifierPlan({
        horizonSeconds: contexte.horizonSeconds,
        operations: contexte.operations,
        slots: contexte.slots,
        segments: segmentsRecomposes,
        workforcePools: contexte.workforcePools,
        zones: contexte.zones,
        nowSeconds: contexte.nowSeconds,
      })
      // Le gel ne s'applique qu'au delta : on écarte les violations FROZEN_WINDOW
      // portant sur des segments inchangés par rapport à l'état actif.
      const violations = verification.violations.filter(v => {
        if (v.code !== 'FROZEN_WINDOW' || v.operationId === undefined) return true
        const avant = actifs.filter(s => s.operationId === v.operationId)
        const apres = segmentsRecomposes.filter(s => s.operationId === v.operationId)
        const cle = (s: PlanSegment) => `${s.operationId}|${s.slotId}|${s.start}|${s.end}`
        const ensembleAvant = new Set(avant.map(cle))
        return !apres.every(s => ensembleAvant.has(cle(s)))
      })
      if (violations.length > 0) {
        throw new ErreurCommandePlanning('CONFLICT', 'plan recomposé invalide au moment de l’application', violations)
      }

      // Écriture atomique : nouvelle version, segments, projection active, audit, outbox.
      const nouvelleVersion = courante.version + 1
      const v = await client.query<{ id: string }>(
        `INSERT INTO plan_version (section_id, version, parent_version_id, source, actor_id, motive)
         VALUES ($1, $2, $3, 'aps', $4, $5) RETURNING id`,
        [simulation.section_id, nouvelleVersion, courante.id, c.acteurId, c.motif],
      )
      const versionId = v.rows[0]!.id

      for (const s of segmentsSection) {
        await client.query(
          'INSERT INTO plan_segment (version_id, operation_id, slot_id, start_at, end_at) VALUES ($1, $2, $3, $4, $5)',
          [versionId, s.operationId, s.slotId, absolu(origine, s.start), absolu(origine, s.end)],
        )
      }

      // Modifications avant/après pour les opérations sélectionnées.
      const idsSelection = new Set(
        contexte.operations.filter(o => c.workOrderIds.includes(o.orderId)).map(o => o.id),
      )
      for (const opId of idsSelection) {
        const avant = actifs.filter(s => s.operationId === opId).map(s => versDto(origine, s))
        const apres = segmentsSection.filter(s => s.operationId === opId).map(s => versDto(origine, s))
        const cle = (s: SegmentCommande) => `${s.operationId}|${s.slotId}|${s.startAt}|${s.endAt}`
        const ensembleAvant = new Set(avant.map(cle))
        if (avant.length !== apres.length || !apres.every(s => ensembleAvant.has(cle(s)))) {
          await client.query(
            'INSERT INTO plan_change (version_id, operation_id, before_segments, after_segments) VALUES ($1, $2, $3, $4)',
            [versionId, opId, JSON.stringify(avant), JSON.stringify(apres)],
          )
        }
      }

      // Projection active remplacée dans la même transaction.
      await client.query('DELETE FROM plan_segment_active WHERE section_id = $1', [simulation.section_id])
      for (const s of segmentsSection) {
        await client.query(
          `INSERT INTO plan_segment_active (section_id, version_id, operation_id, slot_id, start_at, end_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [simulation.section_id, versionId, s.operationId, s.slotId, absolu(origine, s.start), absolu(origine, s.end)],
        )
      }

      // Consommation du jeton et trace des OF appliqués.
      await client.query('UPDATE simulation_preview SET consumed_at = now() WHERE id = $1', [jeton.id])
      for (const ofId of c.workOrderIds) {
        await client.query(
          `INSERT INTO simulation_applied_order (simulation_id, work_order_id, plan_version_id)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [c.simulationId, ofId, versionId],
        )
      }

      // Cycle de la simulation : DRAFT → APPLIED.
      const transition = await transitionSimulation(client, c.simulationId, 'APPLIED', ['DRAFT'])
      if (!transition) throw new ErreurCommandePlanning('CONFLICT', 'transition de cycle refusée')

      await appendAudit(client, {
        actorId: c.acteurId,
        action: 'simulation.applied',
        entity: 'simulation',
        entityId: c.simulationId,
        scope: `section:${simulation.section_id}`,
        correlationId: c.correlationId,
        result: 'ok',
        motive: c.motif,
        payload: { version: nouvelleVersion, workOrderIds: c.workOrderIds },
      })
      await appendOutbox(client, simulation.section_id, 'plan.committed', {
        schemaVersion: 1,
        planVersion: nouvelleVersion,
        scope: 'section',
        sectionId: simulation.section_id,
        source: 'aps',
        simulationId: c.simulationId,
      })

      const resultat: ResultatApplicationSimulation = {
        version: nouvelleVersion,
        appliedWorkOrderIds: c.workOrderIds,
        correlationId: c.correlationId,
        rejoue: false,
      }
      await enregistrerRecu(client, c.acteurId, c.cleIdempotence, 'simulation.apply', contenu, {
        version: resultat.version,
        appliedWorkOrderIds: resultat.appliedWorkOrderIds,
        correlationId: resultat.correlationId,
      })
      return resultat
    })
  } catch (erreur) {
    const traduit = traduireErreurPg(erreur)
    await tracerRefus(pool, trace, traduit)
    throw traduit
  }
}
