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
import { translationStricte } from './zones.js'

/** Contexte explicite d'une commande de planning (construit par l'appelant). */
export interface ContextePlanification {
  /** Origine stable des secondes relatives (instant UTC en millisecondes). */
  origineUtcMs: number
  horizonSeconds: number
  operations: PlanOperation[]
  slots: PlanSlot[]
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
