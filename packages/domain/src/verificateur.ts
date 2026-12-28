// Vérificateur indépendant d'un plan (MES-008) : contrôle hors solveur, déterministe.
// Toute violation est expliquée par un code stable (REQ-APS-007). Aucune date inventée.

import type { PlanInput, PlanOperation, PlanSegment, PlageEffectif, ResultatVerification, Violation, WindowSec } from './plan.js'
import { zoneTouchee } from './zones.js'

/** Plages ouvertes d'un slot. */
export function slotWindows(input: PlanInput, slotId: string): WindowSec[] {
  return input.slots.find(s => s.id === slotId)?.windows ?? []
}

/** Un segment est entièrement couvert par les plages ouvertes du slot (bornes [début, fin[). */
export function segmentCoveredBy(segment: { start: number; end: number }, windows: WindowSec[]): boolean {
  let reste = segment.end - segment.start
  for (const w of windows) {
    const a = Math.max(w.start, segment.start)
    const b = Math.min(w.end, segment.end)
    if (b > a) reste -= b - a
  }
  return reste <= 0
}

function op(input: PlanInput, id: string): PlanOperation | undefined {
  return input.operations.find(o => o.id === id)
}

/** Vérifie un plan proposé contre toutes les contraintes dures. */
export function verifierPlan(input: PlanInput): ResultatVerification {
  const violations: Violation[] = []
  const parOperation = new Map<string, PlanSegment[]>()

  for (const s of input.segments) {
    const o = op(input, s.operationId)
    if (!o) {
      violations.push({ code: 'UNESTIMATED_OPERATION', operationId: s.operationId, detail: 'opération inconnue du plan' })
      continue
    }
    if (s.end <= s.start) violations.push({ code: 'SEGMENT_INVALIDE', operationId: s.operationId, detail: 'durée non positive' })
    if (!o.slotIds.includes(s.slotId)) violations.push({ code: 'NO_ELIGIBLE_RESOURCE', operationId: s.operationId, slotId: s.slotId, detail: 'slot non éligible' })
    if (s.end > input.horizonSeconds) violations.push({ code: 'OUTSIDE_HORIZON', operationId: s.operationId, detail: `fin ${s.end} > horizon ${input.horizonSeconds}` })
    if (!segmentCoveredBy(s, slotWindows(input, s.slotId))) {
      violations.push({ code: 'CALENDAR_CAPACITY', operationId: s.operationId, slotId: s.slotId, detail: 'segment hors plages ouvertes' })
    }
    // Verrou : le placement conservé doit être respecté.
    if (o.locked) {
      const meme = o.locked.slotId === undefined || o.locked.slotId === s.slotId
      const memePlage = s.start >= o.locked.start && s.end <= o.locked.end
      if (!meme || !memePlage) violations.push({ code: 'LOCK_CONFLICT', operationId: s.operationId, detail: 'placement contraire au verrou' })
    }
    // Gel : un travail non commencé ne peut entrer dans la zone gelée.
    if (!o.started && !o.locked && zoneTouchee(s.start, s.end, input.zones) === 'gelee' && s.start < input.zones.frozenUntilSeconds) {
      violations.push({ code: 'FROZEN_WINDOW', operationId: s.operationId, detail: 'segment en zone gelée' })
    }
    const liste = parOperation.get(s.operationId) ?? []
    liste.push(s)
    parOperation.set(s.operationId, liste)
  }

  // Chevauchements par slot.
  const parSlot = new Map<string, PlanSegment[]>()
  for (const s of input.segments) {
    const liste = parSlot.get(s.slotId) ?? []
    liste.push(s)
    parSlot.set(s.slotId, liste)
  }
  for (const [slotId, liste] of parSlot) {
    const tries = [...liste].sort((a, b) => a.start - b.start)
    for (let i = 1; i < tries.length; i++) {
      if (tries[i]!.start < tries[i - 1]!.end) {
        violations.push({ code: 'RESOURCE_CAPACITY', slotId, operationId: tries[i]!.operationId, detail: `chevauchement avec ${tries[i - 1]!.operationId}` })
      }
    }
    // Réglage entre voisins de slot : l'écart doit couvrir le réglage du successeur.
    for (let i = 1; i < tries.length; i++) {
      const a = op(input, tries[i - 1]!.operationId)
      const b = op(input, tries[i]!.operationId)
      if (a && b && a.setupKey !== b.setupKey) {
        if (tries[i]!.start - tries[i - 1]!.end < b.setupSeconds) {
          violations.push({ code: 'SETUP_CONFLICT', slotId, operationId: b.id, detail: `réglage ${b.setupSeconds} s non couvert par l'écart ${tries[i]!.start - tries[i - 1]!.end} s` })
        }
      }
    }
  }

  for (const o of input.operations) {
    if (!Number.isInteger(o.durationSeconds) || o.durationSeconds <= 0) {
      violations.push({ code: 'UNESTIMATED_OPERATION', operationId: o.id, detail: 'charge réelle absente ou non positive' })
    }
    const segs = parOperation.get(o.id) ?? []
    if (segs.length === 0) continue
    const debut = Math.min(...segs.map(s => s.start))
    if (o.earliestStartSeconds !== undefined && debut < o.earliestStartSeconds) {
      violations.push({ code: 'PREDECESSOR_NOT_SCHEDULABLE', operationId: o.id, detail: `début ${debut} < borne avancée ${o.earliestStartSeconds}` })
    }
    const predecesseurs = [
      ...(o.predecessorId ? [{ id: o.predecessorId, minDelaySeconds: o.minDelaySeconds, completedEndSeconds: undefined }] : []),
      ...(o.predecessors ?? []),
    ]
    const vus = new Set<string>()
    for (const predecesseur of predecesseurs) {
      if (vus.has(predecesseur.id)) continue
      vus.add(predecesseur.id)
      const predSegs = parOperation.get(predecesseur.id) ?? []
      const finPred = predSegs.length > 0
        ? Math.max(...predSegs.map(s => s.end))
        : predecesseur.completedEndSeconds
      if (finPred === undefined) {
        violations.push({ code: 'PREDECESSOR_NOT_SCHEDULABLE', operationId: o.id, detail: `prédécesseur ${predecesseur.id} non placé ou sans borne terminée` })
        continue
      }
      if (debut < finPred + predecesseur.minDelaySeconds) {
        violations.push({ code: 'PREDECESSOR_NOT_SCHEDULABLE', operationId: o.id, detail: `début ${debut} < fin prédécesseur ${finPred} + délai ${predecesseur.minDelaySeconds}` })
      }
    }
  }

  // Effectifs agrégés par plage et par intervalle entre changements.
  const pools = new Set(input.workforcePools.map(p => p.poolId))
  for (const o of input.operations) {
    for (const besoin of o.workforce) pools.add(besoin.poolId)
  }
  for (const poolId of pools) {
    const demandes = input.segments.flatMap(s => {
      const o = op(input, s.operationId)
      const b = o?.workforce.find(w => w.poolId === poolId)
      return b ? [{ start: s.start, end: s.end, count: b.count }] : []
    })
    const plages = input.workforcePools.filter(p => p.poolId === poolId)
    const points = [...new Set([...demandes.flatMap(d => [d.start, d.end]), ...plages.flatMap(p => [p.start, p.end])])].sort((a, b) => a - b)
    for (let i = 0; i + 1 < points.length; i++) {
      const debut = points[i]!
      const fin = points[i + 1]!
      const milieu = (debut + fin) / 2
      const besoin = demandes.filter(d => d.start <= milieu && milieu < d.end).reduce((s, d) => s + d.count, 0)
      if (besoin === 0) continue
      const declare = plages.some(p => p.start <= milieu && milieu < p.end)
      if (!declare) {
        violations.push({ code: 'WORKFORCE_UNKNOWN', detail: `effectif du groupe ${poolId} inconnu à ${milieu}` })
        continue
      }
      const dispo = Math.max(...plages.filter(p => p.start <= milieu && milieu < p.end).map(p => p.headcount))
      if (besoin > dispo) violations.push({ code: 'WORKFORCE_CAPACITY', detail: `besoin ${besoin} > effectif ${dispo} pour ${poolId} à ${milieu}` })
    }
  }

  // Durée des segments = charge de l'opération (une seule fois, même multisegment).
  for (const [operationId, segs] of parOperation) {
    const o = op(input, operationId)
    if (!o) continue
    const duree = segs.reduce((s, x) => s + (x.end - x.start), 0)
    if (duree !== o.durationSeconds) {
      violations.push({ code: 'SEGMENT_INVALIDE', operationId, detail: `durée ${duree} ≠ charge ${o.durationSeconds}` })
    }
  }

  return { ok: violations.length === 0, violations }
}

/** Indique si un plan proposé est engageable : aucune violation et tout placé a une raison. */
export function planEngageable(input: PlanInput, unplaced: { operationId: string; reasons: { code: string }[] }[]): boolean {
  if (!verifierPlan(input).ok) return false
  const places = new Set(input.segments.map(s => s.operationId))
  return input.operations.every(o => places.has(o.id) || unplaced.some(u => u.operationId === o.id && u.reasons.length > 0))
}

export type { PlageEffectif }
