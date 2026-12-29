// Commandes de planning manuel (MES-011) : déplacement strict, verrous et restauration.
// Fonctions pures : chaque commande reçoit un contexte explicite et une horloge
// (secondes relatives à une origine stable, REQ-APS-004). Aucune dépendance d'infrastructure.

import type {
  PlanInput,
  PlanOperation,
  PlanSegment,
  PlanSlot,
  PlageEffectif,
  Violation,
  ZonesStabilite,
} from './plan.js'
import { verifierPlan } from './verificateur.js'
import { phaseSecondsTotal, repartirPhasesOperation } from './workforce.js'
import { translationStricte } from './zones.js'

/** Contexte explicite d'une commande de planning (construit par l'appelant). */
export interface ContextePlanification {
  /** Origine stable des secondes relatives (instant UTC en millisecondes). */
  origineUtcMs: number
  horizonSeconds: number
  operations: PlanOperation[]
  slots: PlanSlot[]
  setupRules?: { fromSetupKey: string; toSetupKey: string; setupSeconds: number }[]
  workforcePools: PlageEffectif[]
  zones: ZonesStabilite
  nowSeconds: number
}

export type ResultatCommande =
  | { ok: true; segments: PlanSegment[]; deltaSeconds: number }
  | { ok: false; violations: Violation[] }

function construireInput(contexte: ContextePlanification, segments: PlanSegment[]): PlanInput {
  return {
    horizonSeconds: contexte.horizonSeconds,
    operations: contexte.operations,
    slots: contexte.slots,
    setupRules: contexte.setupRules,
    segments,
    workforcePools: contexte.workforcePools,
    zones: contexte.zones,
    nowSeconds: contexte.nowSeconds,
  }
}

/** Segments inchangés par la commande (identiques à l'état actif). */
function segmentsIdentiques(a: PlanSegment[], b: PlanSegment[]): boolean {
  if (a.length !== b.length) return false
  const cle = (s: PlanSegment) => `${s.operationId}|${s.slotId}|${s.start}|${s.end}`
  const ensemble = new Set(a.map(cle))
  return b.every(s => ensemble.has(cle(s)))
}

/**
 * Le gel conserve les engagements antérieurs (REQ-GANTT-004) : il ne s'applique
 * qu'au delta de la commande. Les violations FROZEN_WINDOW portant sur des
 * opérations dont les segments sont inchangés sont donc écartées de la revalidation.
 */
function violationsDuDelta(violations: Violation[], segmentsActifs: PlanSegment[], segmentsRecomposes: PlanSegment[]): Violation[] {
  return violations.filter(v => {
    if (v.code !== 'FROZEN_WINDOW' || v.operationId === undefined) return true
    const avant = segmentsActifs.filter(s => s.operationId === v.operationId)
    const apres = segmentsRecomposes.filter(s => s.operationId === v.operationId)
    return !segmentsIdentiques(avant, apres)
  })
}

/**
 * Commande de déplacement manuel (REQ-GANTT-003, cas GNT-01).
 * L'unité déplacée est l'opération entière : seul le nouvel instant de début est accepté,
 * le serveur calcule le décalage. Aucun changement de ressource, de durée, de quantité
 * ou de découpage n'est possible par construction. Toute incompatibilité (collision,
 * fermeture, capacité, effectif, précédence, gel, verrou) rejette la commande entière.
 */
export function commanderDeplacement(
  contexte: ContextePlanification,
  segmentsActifs: PlanSegment[],
  operationId: string,
  nouveauDebutSeconds: number,
): ResultatCommande {
  const op = contexte.operations.find(o => o.id === operationId)
  if (!op) {
    return { ok: false, violations: [{ code: 'UNESTIMATED_OPERATION', operationId, detail: 'opération inconnue du contexte' }] }
  }
  const segmentsOp = segmentsActifs.filter(s => s.operationId === operationId)
  if (segmentsOp.length === 0) {
    return { ok: false, violations: [{ code: 'UNESTIMATED_OPERATION', operationId, detail: 'opération non placée : une affectation initiale distincte est requise' }] }
  }
  if (op.locked) {
    return { ok: false, violations: [{ code: 'LOCK_CONFLICT', operationId, detail: 'opération verrouillée : retirer le verrou avant tout déplacement ordinaire' }] }
  }
  if (!Number.isInteger(nouveauDebutSeconds)) {
    return { ok: false, violations: [{ code: 'SEGMENT_INVALIDE', operationId, detail: 'instant de début entier en secondes exigé' }] }
  }
  const debutActuel = Math.min(...segmentsOp.map(s => s.start))
  const deltaSeconds = nouveauDebutSeconds - debutActuel

  const translation = translationStricte(segmentsOp, deltaSeconds, construireInput(contexte, segmentsActifs))
  if (!translation.ok) return translation

  // Revalidation complète du plan recomposé : capacité, calendriers, effectifs,
  // précédences et réglages de toutes les opérations, pas seulement de la déplacée.
  const recompose = [...segmentsActifs.filter(s => s.operationId !== operationId), ...translation.segments]
  const verification = verifierPlan(construireInput(contexte, recompose))
  const violations = violationsDuDelta(verification.violations, segmentsActifs, recompose)
  if (violations.length > 0) return { ok: false, violations }
  return { ok: true, segments: recompose, deltaSeconds }
}

export type ResultatAffectationInitiale =
  | { ok: true; segments: PlanSegment[]; created: PlanSegment }
  | { ok: false; violations: Violation[] }

export function commanderAffectationInitiale(
  contexte: ContextePlanification,
  segmentsActifs: PlanSegment[],
  operationId: string,
  slotId: string,
  nouveauDebutSeconds: number,
): ResultatAffectationInitiale {
  const operation = contexte.operations.find(candidate => candidate.id === operationId)
  if (!operation) {
    return { ok: false, violations: [{ code: 'UNESTIMATED_OPERATION', operationId, detail: 'opération inconnue du contexte' }] }
  }
  if (segmentsActifs.some(segment => segment.operationId === operationId)) {
    return { ok: false, violations: [{ code: 'SEGMENT_INVALIDE', operationId, detail: 'opération déjà placée : utiliser la translation stricte' }] }
  }
  if (operation.started || operation.locked) {
    return { ok: false, violations: [{ code: 'LOCK_CONFLICT', operationId, detail: 'un encours ou un verrou exige une nouvelle simulation' }] }
  }
  if (!operation.slotIds.includes(slotId)) {
    return { ok: false, violations: [{ code: 'NO_ELIGIBLE_RESOURCE', operationId, slotId, detail: 'slot inéligible pour cette opération' }] }
  }
  if (!Number.isInteger(nouveauDebutSeconds)) {
    return { ok: false, violations: [{ code: 'SEGMENT_INVALIDE', operationId, detail: 'instant de début entier en secondes exigé' }] }
  }
  const durationSeconds = operation.phaseDurations ? phaseSecondsTotal(operation.phaseDurations) : operation.durationSeconds
  if (durationSeconds <= 0 || durationSeconds !== operation.durationSeconds) {
    return { ok: false, violations: [{ code: 'UNESTIMATED_OPERATION', operationId, detail: 'charge restante et phases incohérentes : nouvelle simulation requise' }] }
  }
  const proposed: PlanSegment = {
    operationId,
    slotId,
    start: nouveauDebutSeconds,
    end: nouveauDebutSeconds + durationSeconds,
  }
  const allocated = repartirPhasesOperation(operation, [proposed])
  if (!allocated.ok) {
    return { ok: false, violations: [{ code: 'SEGMENT_INVALIDE', operationId, slotId, detail: allocated.reason }] }
  }
  const recompose = [...segmentsActifs, ...allocated.segments]
  const verification = verifierPlan(construireInput(contexte, recompose))
  const violations = violationsDuDelta(verification.violations, segmentsActifs, recompose)
    .filter(violation => violation.code !== 'FROZEN_WINDOW' || violation.operationId !== operationId)
  if (violations.length > 0) return { ok: false, violations }
  return { ok: true, segments: recompose, created: allocated.segments[0]! }
}

/** Verrou manuel mémorisé (REQ-GANTT-004) : auteur, horodatage, motif, périmètre, version. */
export interface VerrouManuel {
  id: string
  operationId: string
  slotId?: string
  startSeconds: number
  endSeconds: number
  auteurId: string
  motif: string
  version: number
  creeLeSeconds: number
}

export type ResultatValidation = { ok: true } | { ok: false; reason: string }

/**
 * Pose d'un verrou : motif exigé, opération connue et placée. Le périmètre est
 * l'enveloppe de ses segments ; le slot n'est mémorisé que si l'opération est
 * monoslot. Un déplacement manuel sans verrou ne crée pas d'immobilisation.
 */
export function validerPoseVerrou(
  contexte: ContextePlanification,
  segmentsActifs: PlanSegment[],
  verrousActifs: VerrouManuel[],
  operationId: string,
  motif: string,
): { ok: true; perimetre: { operationId: string; slotId?: string; startSeconds: number; endSeconds: number } } | { ok: false; reason: string } {
  if (!motif.trim()) return { ok: false, reason: 'motif obligatoire pour poser un verrou' }
  const op = contexte.operations.find(o => o.id === operationId)
  if (!op) return { ok: false, reason: 'opération inconnue du contexte' }
  const segmentsOp = segmentsActifs.filter(s => s.operationId === operationId)
  if (segmentsOp.length === 0) return { ok: false, reason: 'opération non placée : impossible de la verrouiller' }
  if (verrousActifs.some(v => v.operationId === operationId)) return { ok: false, reason: 'opération déjà verrouillée' }
  const slots = new Set(segmentsOp.map(s => s.slotId))
  return {
    ok: true,
    perimetre: {
      operationId,
      slotId: slots.size === 1 ? segmentsOp[0]!.slotId : undefined,
      startSeconds: Math.min(...segmentsOp.map(s => s.start)),
      endSeconds: Math.max(...segmentsOp.map(s => s.end)),
    },
  }
}

/** Retrait d'un verrou par une personne habilitée, avec motif et audit. */
export function validerRetraitVerrou(verrou: VerrouManuel | undefined, motif: string): ResultatValidation {
  if (!verrou) return { ok: false, reason: 'verrou introuvable ou déjà retiré' }
  if (!motif.trim()) return { ok: false, reason: 'motif obligatoire pour retirer un verrou' }
  return { ok: true }
}

/**
 * Prévisualisation de restauration (REQ-HIST-001, cas HIS-01) : proposition fondée
 * sur une ancienne version, soumise aux contraintes ACTUELLES (calendriers, maintenances,
 * effectifs, verrous). Aucun effacement de l'historique ; la restauration effective
 * crée un nouvel engagement validé. Refusée si une maintenance est apparue sur les
 * segments cibles. Le gel est recalculé à l'engagement ; la prévisualisation écarte
 * les violations de gel portant sur des segments inchangés.
 */
export function previsualiserRestauration(
  contexte: ContextePlanification,
  segmentsActifs: PlanSegment[],
  segmentsCibles: PlanSegment[],
): { ok: true; segments: PlanSegment[] } | { ok: false; violations: Violation[] } {
  const verification = verifierPlan(construireInput(contexte, segmentsCibles))
  const violations = violationsDuDelta(verification.violations, segmentsActifs, segmentsCibles)
  if (violations.length > 0) return { ok: false, violations }
  return { ok: true, segments: segmentsCibles }
}

// ---------------------------------------------------------------------------
// Sélection et application partielle (MES-013, REQ-GANTT-005, cas SEL-01).
// ---------------------------------------------------------------------------

export interface ModificationOperation {
  operationId: string
  orderId: string
  before: PlanSegment[]
  after: PlanSegment[]
}

export interface ExclusionSelection {
  workOrderId: string
  reason: string
}

export interface ResultatRecomposition {
  ok: boolean
  segments: PlanSegment[]
  violations: Violation[]
  modifications: ModificationOperation[]
  exclusions: ExclusionSelection[]
}

/**
 * Recompose le plan pour une sélection d'OF entiers (REQ-GANTT-005, cas SEL-01).
 *
 * Les opérations des OF sélectionnés sont remplacées par les segments proposés
 * par la simulation ; les opérations des OF écartés conservent leurs engagements
 * actuels. Le plan recomposé est revalidé dans son ensemble : prédécesseurs,
 * successeurs, délais, réglages voisins, personnel partagé, machines, plages,
 * verrous et gel.
 *
 * Si B suppose que A libère son créneau, appliquer B seul échoue : le prédécesseur
 * ou la ressource reste occupée par A. Confirmer A et B ensemble réussit si le
 * plan recomposé est faisable. Les OF ignorés conservent leurs segments.
 */
export function recomposerPlanSelection(
  contexte: ContextePlanification,
  segmentsActifs: PlanSegment[],
  segmentsProposes: PlanSegment[],
  workOrderIds: string[],
): ResultatRecomposition {
  const selection = new Set(workOrderIds)
  const operationsParOF = new Map<string, PlanOperation[]>()
  for (const op of contexte.operations) {
    const liste = operationsParOF.get(op.orderId) ?? []
    liste.push(op)
    operationsParOF.set(op.orderId, liste)
  }

  // OF sélectionnés inconnus du contexte : exclus avec raison.
  const exclusions: ExclusionSelection[] = []
  for (const ofId of workOrderIds) {
    if (!operationsParOF.has(ofId)) {
      exclusions.push({ workOrderId: ofId, reason: 'OF inconnu du périmètre de la section' })
    }
  }

  const idsOperationsSelectionnees = new Set(
    contexte.operations.filter(o => selection.has(o.orderId)).map(o => o.id),
  )

  // Segments conservés : ceux des OF non sélectionnés (engagements inchangés).
  const conserves = segmentsActifs.filter(s => !idsOperationsSelectionnees.has(s.operationId))

  // Segments proposés pour les opérations des OF sélectionnés uniquement.
  const proposesRetenus = segmentsProposes.filter(s => idsOperationsSelectionnees.has(s.operationId))

  // Opérations sélectionnées sans proposition : exclues avec raison exploitable.
  const operationsSansProposition = contexte.operations.filter(
    o => selection.has(o.orderId) && !proposesRetenus.some(s => s.operationId === o.id) && !o.started,
  )
  for (const op of operationsSansProposition) {
    const ofId = op.orderId
    if (!exclusions.some(e => e.workOrderId === ofId)) {
      exclusions.push({
        workOrderId: ofId,
        reason: `opération ${op.id} non placée par la simulation : aucun segment proposé`,
      })
    }
  }

  const recompose = [...conserves, ...proposesRetenus]

  // Revalidation complète du plan recomposé.
  const verification = verifierPlan(construireInput(contexte, recompose))
  const violations = violationsDuDelta(verification.violations, segmentsActifs, recompose)

  // Modifications : opérations dont les segments changent.
  const modifications: ModificationOperation[] = []
  for (const op of contexte.operations) {
    if (!selection.has(op.orderId)) continue
    const avant = segmentsActifs.filter(s => s.operationId === op.id)
    const apres = recompose.filter(s => s.operationId === op.id)
    if (!segmentsIdentiques(avant, apres)) {
      modifications.push({ operationId: op.id, orderId: op.orderId, before: avant, after: apres })
    }
  }

  return {
    ok: violations.length === 0,
    segments: recompose,
    violations,
    modifications,
    exclusions,
  }
}
