// Indicateurs de comparaison de plans (MES-015, REQ-APS-009, cas CMP-01).
// Fonctions pures : chaque calcul reçoit des données explicites et une horloge.
// Une opération multisegment est comptée une seule fois. « Non calculable »
// si le dénominateur est nul.

import type { PlanOperation, PlanSegment } from './plan.js'

export interface IndicateursComparaison {
  /** Nombre d'OF dont au moins une opération n'est pas placée. */
  ofIncomplets: number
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
  /** Charge par slot dans la fenêtre (secondes occupées). */
  chargeParSlot: Map<string, number>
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
  for (const [orderId, ops] of ofAvecOperation) {
    const complet = ops.every(op => (parOperation.get(op.id) ?? []).length > 0)
    if (complet) ofComplets.add(orderId)
    else ofIncomplets++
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

  // Pic d'effectif simultané par groupe (balayage des intervalles entre changements).
  const picEffectifParGroupe = new Map<string, number>()
  const groupes = new Set(operations.flatMap(o => o.workforce.map(w => w.poolId)))
  for (const poolId of groupes) {
    const demandes = segmentsFenetre.flatMap(s => {
      const op = operations.find(o => o.id === s.operationId)
      const besoin = op?.workforce.find(w => w.poolId === poolId)
      return besoin ? [{ start: s.start, end: s.end, count: besoin.count }] : []
    })
    if (demandes.length === 0) {
      picEffectifParGroupe.set(poolId, 0)
      continue
    }
    const points = [...new Set(demandes.flatMap(d => [d.start, d.end]))].sort((a, b) => a - b)
    let pic = 0
    for (let i = 0; i + 1 < points.length; i++) {
      const milieu = (points[i]! + points[i + 1]!) / 2
      const simultanie = demandes
        .filter(d => d.start <= milieu && milieu < d.end)
        .reduce((sum, d) => sum + d.count, 0)
      pic = Math.max(pic, simultanie)
    }
    picEffectifParGroupe.set(poolId, pic)
  }

  return {
    ofIncomplets,
    retardCumuleSeconds,
    retardMaxSeconds,
    ofUrgentsEnRetard,
    operationsDeplacees,
    decalageAbsoluSeconds,
    chargeParSlot,
    picEffectifParGroupe,
  }
}

/** Écart entre deux jeux d'indicateurs (comparaison de scénarios, CMP-01). */
export interface EcartsIndicateurs {
  ofIncomplets: number
  retardCumuleSeconds: number
  retardMaxSeconds: number
  ofUrgentsEnRetard: number
  operationsDeplacees: number
  decalageAbsoluSeconds: number
}

export function comparerIndicateurs(
  reference: IndicateursComparaison,
  variante: IndicateursComparaison,
): EcartsIndicateurs {
  return {
    ofIncomplets: variante.ofIncomplets - reference.ofIncomplets,
    retardCumuleSeconds: variante.retardCumuleSeconds - reference.retardCumuleSeconds,
    retardMaxSeconds: variante.retardMaxSeconds - reference.retardMaxSeconds,
    ofUrgentsEnRetard: variante.ofUrgentsEnRetard - reference.ofUrgentsEnRetard,
    operationsDeplacees: variante.operationsDeplacees - reference.operationsDeplacees,
    decalageAbsoluSeconds: variante.decalageAbsoluSeconds - reference.decalageAbsoluSeconds,
  }
}
