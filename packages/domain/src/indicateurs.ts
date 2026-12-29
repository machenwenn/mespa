// Indicateurs de comparaison de plans (MES-015, REQ-APS-009, cas CMP-01).
// Fonctions pures : chaque calcul reçoit des données explicites et une horloge.
// Une opération multisegment est comptée une seule fois. « Non calculable »
// si le dénominateur est nul.

import type { PlanOperation, PlanSegment, ZonesStabilite } from './plan.js'
import { analyserEffectifsPlan } from './workforce.js'
import { zoneDeplacement, type Zone } from './zones.js'

export interface IndicateursComparaison {
  /** Nombre d'OF dont au moins une opération n'est pas placée. */
  ofIncomplets: number
  ofSansEcheance: number
  /** Retard positif cumulé (secondes) sur les OF terminés dans la fenêtre. */
  retardCumuleSeconds: number
  /** Retard maximal (secondes) par OF terminé. */
  retardMaxSeconds: number
  /** Nombre d'OF urgents en retard. */
  ofUrgentsEnRetard: number
  /** Nombre d'opérations déplacées par rapport à la référence (comptées une fois). */
  operationsDeplacees: number
  /** Somme des décalages absolus (secondes) des opérations déplacées. */
  decalageAbsoluSeconds: number
  operationsDeplaceesParZone: Map<Zone, number>
  setupCount: number
  setupSeconds: number
  /** Charge par slot dans la fenêtre (secondes occupées). */
  chargeParSlot: Map<string, number>
  ratioChargeParSlot: Map<string, number | null>
  /** Pic d'effectif simultané demandé par groupe. */
  picEffectifParGroupe: Map<string, number>
}

export interface EntreeIndicateurs {
  operations: PlanOperation[]
  segments: PlanSegment[]
  /** Segments de référence pour le calcul des déplacements (optionnel). */
  segmentsReference?: PlanSegment[]
  /** Bornes de la fenêtre [debut, fin[ en secondes relatives. */
  fenetre: { debut: number; fin: number }
  /** Instant de référence pour le calcul des retards (secondes relatives). */
  maintenantSeconds: number
  zones?: ZonesStabilite
  secondesOuvertesParSlot?: ReadonlyMap<string, number | null>
}

function cleSegment(s: PlanSegment): string {
  return `${s.operationId}|${s.slotId}|${s.start}|${s.end}`
}

/**
 * Calcule les indicateurs de comparaison d'un plan (REQ-APS-009, CMP-01).
 * Un OF est « incomplet » si au moins une de ses opérations n'a aucun segment
 * dans la fenêtre. Le retard d'un OF terminé est mesuré entre sa fin planifiée
 * et son échéance ; sans échéance, l'OF est exclu du calcul de retard.
 * Une opération multisegment est comptée une seule fois pour les déplacements.
 */
export function calculerIndicateurs(entree: EntreeIndicateurs): IndicateursComparaison {
  const { operations, segments, segmentsReference, fenetre } = entree

  // Segments dans la fenêtre, groupés par opération.
  const segmentsFenetre = segments.filter(s => s.end > fenetre.debut && s.start < fenetre.fin)
  const parOperation = new Map<string, PlanSegment[]>()
  for (const s of segmentsFenetre) {
    const liste = parOperation.get(s.operationId) ?? []
    liste.push(s)
    parOperation.set(s.operationId, liste)
  }

  // OF incomplets : au moins une opération sans segment dans la fenêtre.
  const ofParOperation = new Map<string, string>() // operationId → orderId
  for (const op of operations) ofParOperation.set(op.id, op.orderId)
  const ofComplets = new Set<string>()
  const ofAvecOperation = new Map<string, PlanOperation[]>()
  for (const op of operations) {
    const liste = ofAvecOperation.get(op.orderId) ?? []
    liste.push(op)
    ofAvecOperation.set(op.orderId, liste)
  }
  let ofIncomplets = 0
  let ofSansEcheance = 0
  for (const [orderId, ops] of ofAvecOperation) {
    const complet = ops.every(op => (parOperation.get(op.id) ?? []).length > 0)
    if (complet) ofComplets.add(orderId)
    else ofIncomplets++
    if (!ops.some(op => op.dueSeconds !== undefined)) ofSansEcheance++
  }

  // Retards : pour chaque OF terminé (toutes opérations placées) avec échéance.
  let retardCumuleSeconds = 0
  let retardMaxSeconds = 0
  let ofUrgentsEnRetard = 0
  for (const [orderId, ops] of ofAvecOperation) {
    if (!ofComplets.has(orderId)) continue
    const opAVECEcheance = ops.find(o => o.dueSeconds !== undefined)
    if (!opAVECEcheance) continue // sans échéance : exclu du calcul de retard
    const finOF = Math.max(...ops.flatMap(op => (parOperation.get(op.id) ?? []).map(s => s.end)))
    const retard = Math.max(0, finOF - opAVECEcheance.dueSeconds!)
    if (retard > 0) {
      retardCumuleSeconds += retard
      retardMaxSeconds = Math.max(retardMaxSeconds, retard)
      if (ops.some(o => o.urgent)) ofUrgentsEnRetard++
    }
  }

  // Déplacements par rapport à la référence : opérations dont les segments diffèrent.
  let operationsDeplacees = 0
  let decalageAbsoluSeconds = 0
  const operationsDeplaceesParZone = new Map<Zone, number>([['gelee', 0], ['limitee', 0], ['libre', 0]])
  if (segmentsReference) {
    const refParOperation = new Map<string, PlanSegment[]>()
    for (const s of segmentsReference) {
      const liste = refParOperation.get(s.operationId) ?? []
      liste.push(s)
      refParOperation.set(s.operationId, liste)
    }
    const operationsComparees = new Set([...parOperation.keys(), ...refParOperation.keys()])
    for (const opId of operationsComparees) {
      const courant = parOperation.get(opId) ?? []
      const reference = refParOperation.get(opId) ?? []
      const cleCourant = new Set(courant.map(cleSegment))
      const cleReference = new Set(reference.map(cleSegment))
      const identiques =
        courant.length === reference.length &&
        courant.every(s => cleReference.has(cleSegment(s))) &&
        reference.every(s => cleCourant.has(cleSegment(s)))
      if (!identiques) {
        // Une opération multisegment est comptée une seule fois.
        operationsDeplacees++
        const debutCourant = courant.length > 0 ? Math.min(...courant.map(s => s.start)) : null
        const debutReference = reference.length > 0 ? Math.min(...reference.map(s => s.start)) : null
        if (debutCourant !== null && debutReference !== null) {
          decalageAbsoluSeconds += Math.abs(debutCourant - debutReference)
        }
        if (entree.zones) {
          const zone = zoneDeplacement(reference, courant, entree.zones)
          operationsDeplaceesParZone.set(zone, (operationsDeplaceesParZone.get(zone) ?? 0) + 1)
        }
      }
    }
  }

  // Charge par slot dans la fenêtre.
  const chargeParSlot = new Map<string, number>()
  for (const s of segmentsFenetre) {
    const debut = Math.max(s.start, fenetre.debut)
    const fin = Math.min(s.end, fenetre.fin)
    chargeParSlot.set(s.slotId, (chargeParSlot.get(s.slotId) ?? 0) + Math.max(0, fin - debut))
  }

  const operationsAvecSetup = new Set<string>()
  let setupSeconds = 0
  for (const segment of segmentsFenetre) {
    const setup = segment.phases?.setup ?? 0
    if (setup <= 0) continue
    const debut = Math.max(segment.start, fenetre.debut)
    const fin = Math.min(segment.start + setup, segment.end, fenetre.fin)
    const secondes = Math.max(0, fin - debut)
    if (secondes > 0) operationsAvecSetup.add(segment.operationId)
    setupSeconds += secondes
  }
  const ratioChargeParSlot = new Map<string, number | null>()
  const slotIds = new Set([...chargeParSlot.keys(), ...(entree.secondesOuvertesParSlot?.keys() ?? [])])
  for (const slotId of slotIds) {
    const disponibles = entree.secondesOuvertesParSlot?.get(slotId)
    const charge = chargeParSlot.get(slotId) ?? 0
    ratioChargeParSlot.set(slotId, disponibles !== null && disponibles !== undefined && disponibles > 0 ? charge / disponibles : null)
  }

  const analyse = analyserEffectifsPlan({
    horizonSeconds: fenetre.fin,
    operations,
    slots: [],
    segments: segmentsFenetre,
    workforcePools: [],
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: entree.maintenantSeconds,
  })
  const picEffectifParGroupe = new Map(analyse.groups.map(group => [group.poolId, group.peak]))

  return {
    ofIncomplets,
    ofSansEcheance,
    retardCumuleSeconds,
    retardMaxSeconds,
    ofUrgentsEnRetard,
    operationsDeplacees,
    decalageAbsoluSeconds,
    operationsDeplaceesParZone,
    setupCount: operationsAvecSetup.size,
    setupSeconds,
    chargeParSlot,
    ratioChargeParSlot,
    picEffectifParGroupe,
  }
}

/** Écart entre deux jeux d'indicateurs (comparaison de scénarios, CMP-01). */
export interface EcartsIndicateurs {
  ofIncomplets: number
  ofSansEcheance: number
  retardCumuleSeconds: number
  retardMaxSeconds: number
  ofUrgentsEnRetard: number
  operationsDeplacees: number
  decalageAbsoluSeconds: number
  setupCount: number
  setupSeconds: number
}

export interface EcartsIndicateursDetaille extends EcartsIndicateurs {
  operationsDeplaceesParZone: Record<Zone, number>
  chargeParSlot: Record<string, number>
  ratioChargeParSlot: Record<string, number | null>
  picEffectifParGroupe: Record<string, number>
}

export function comparerIndicateurs(
  reference: IndicateursComparaison,
  variante: IndicateursComparaison,
): EcartsIndicateurs {
  return {
    ofIncomplets: variante.ofIncomplets - reference.ofIncomplets,
    ofSansEcheance: variante.ofSansEcheance - reference.ofSansEcheance,
    retardCumuleSeconds: variante.retardCumuleSeconds - reference.retardCumuleSeconds,
    retardMaxSeconds: variante.retardMaxSeconds - reference.retardMaxSeconds,
    ofUrgentsEnRetard: variante.ofUrgentsEnRetard - reference.ofUrgentsEnRetard,
    operationsDeplacees: variante.operationsDeplacees - reference.operationsDeplacees,
    decalageAbsoluSeconds: variante.decalageAbsoluSeconds - reference.decalageAbsoluSeconds,
    setupCount: variante.setupCount - reference.setupCount,
    setupSeconds: variante.setupSeconds - reference.setupSeconds,
  }
}

function differenceMap(reference: Map<string, number>, variante: Map<string, number>): Record<string, number> {
  const keys = new Set([...reference.keys(), ...variante.keys()])
  return Object.fromEntries([...keys].sort().map(key => [key, (variante.get(key) ?? 0) - (reference.get(key) ?? 0)]))
}

export function comparerIndicateursDetaille(
  reference: IndicateursComparaison,
  variante: IndicateursComparaison,
): EcartsIndicateursDetaille {
  const zones: Zone[] = ['gelee', 'limitee', 'libre']
  const ratioKeys = new Set([...reference.ratioChargeParSlot.keys(), ...variante.ratioChargeParSlot.keys()])
  return {
    ...comparerIndicateurs(reference, variante),
    operationsDeplaceesParZone: Object.fromEntries(zones.map(zone => [
      zone,
      (variante.operationsDeplaceesParZone.get(zone) ?? 0) - (reference.operationsDeplaceesParZone.get(zone) ?? 0),
    ])) as Record<Zone, number>,
    chargeParSlot: differenceMap(reference.chargeParSlot, variante.chargeParSlot),
    ratioChargeParSlot: Object.fromEntries([...ratioKeys].sort().map(key => {
      const avant = reference.ratioChargeParSlot.get(key)
      const apres = variante.ratioChargeParSlot.get(key)
      return [key, avant === null || avant === undefined || apres === null || apres === undefined ? null : apres - avant]
    })),
    picEffectifParGroupe: differenceMap(reference.picEffectifParGroupe, variante.picEffectifParGroupe),
  }
}
