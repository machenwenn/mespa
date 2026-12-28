// Référence déterministe : premier créneau faisable, fin la plus proche, ressource stable
// (REQ-APS-004.2). Point de comparaison obligatoire du solveur — une heuristique seule ne
// clôt pas la tâche APS, mais cette référence sert de borne et d'amorce.

import type { CodeViolation, PlanInput, PlanOperation, PlanSegment } from './plan.js'
import { comparerPriorite, ORDRE_INITIAL, type ContextePriorite } from './priorites.js'
import { segmentCoveredBy, slotWindows, verifierPlan } from './verificateur.js'
import { operationToucheParLeGel } from './zones.js'
import { repartirPhasesOperation } from './workforce.js'

export interface ResultatReference {
  segments: PlanSegment[]
  unplaced: { operationId: string; reasons: { code: CodeViolation; detail: string }[] }[]
  ordre: string[]
}

function candidatsDebut(input: PlanInput, slotId: string, earliest: number): number[] {
  const windows = slotWindows(input, slotId)
  const points = new Set<number>([earliest])
  for (const w of windows) {
    if (w.start > earliest) points.add(w.start)
  }
  for (const s of input.segments) {
    // Toutes les fins de segments, pas seulement celles du même slot : l'effectif est transverse.
    if (s.end > earliest) points.add(s.end)
    if (s.phases) {
      let curseur = s.start
      for (const phase of ['setup', 'startup', 'run', 'unallocated'] as const) {
        curseur += s.phases[phase]
        if (curseur > earliest && curseur < s.end) points.add(curseur)
      }
    }
  }
  for (const plage of input.workforcePools) {
    if (plage.start > earliest) points.add(plage.start)
    if (plage.end > earliest) points.add(plage.end)
  }
  return [...points].sort((a, b) => a - b)
}

function essaisPlacementSlot(input: PlanInput, op: PlanOperation, slotId: string, debut: number): PlanSegment[] | null {
  const windows = slotWindows(input, slotId)
  if (windows.length === 0) return null
  if (op.interruptible) {
    // Découpe sur les plages ouvertes à partir du début candidat.
    let reste = op.durationSeconds
    let curseur = debut
    const segs: PlanSegment[] = []
    for (const w of windows) {
      const a = Math.max(w.start, curseur)
      if (w.end <= a) continue
      const dispo = w.end - a
      const pris = Math.min(dispo, reste)
      segs.push({ operationId: op.id, slotId, start: a, end: a + pris })
      reste -= pris
      curseur = a + pris
      if (reste <= 0) break
    }
    if (reste > 0) return null
    if (segs.every(s => s.end <= input.horizonSeconds)) {
      const reparti = repartirPhasesOperation(op, segs)
      return reparti.ok ? reparti.segments : null
    }
    return null
  }
  const fin = debut + op.durationSeconds
  if (fin > input.horizonSeconds) return null
  if (!segmentCoveredBy({ start: debut, end: fin }, windows)) return null
  const reparti = repartirPhasesOperation(op, [{ operationId: op.id, slotId, start: debut, end: fin }])
  return reparti.ok ? reparti.segments : null
}

/**
 * Construit un plan de référence déterministe. L'entrée est enrichie au fur et à mesure :
 * on vérifie chaque placement avec le vérificateur indépendant avant de le retenir.
 */
export function construireReference(base: Omit<PlanInput, 'segments'>, ctx: ContextePriorite = { ordre: ORDRE_INITIAL, finAuPlusTot: () => Number.POSITIVE_INFINITY }): ResultatReference {
  const proteges = new Set<string>()
  const segmentsInitiaux: PlanSegment[] = []
  for (const op of base.operations) {
    const references = op.referenceSegments ?? []
    if (references.length > 0 && (op.started || op.locked || operationToucheParLeGel(op, base.zones))) {
      proteges.add(op.id)
      segmentsInitiaux.push(...references.map(segment => ({ ...segment })))
    } else if (op.started && op.startedSegment) {
      proteges.add(op.id)
      segmentsInitiaux.push({ operationId: op.id, ...op.startedSegment })
    } else if (op.locked?.slotId) {
      proteges.add(op.id)
      segmentsInitiaux.push({ operationId: op.id, slotId: op.locked.slotId, start: op.locked.start, end: op.locked.end })
    }
  }
  const input: PlanInput = { ...base, segments: segmentsInitiaux }
  const ordre = [...base.operations].sort((a, b) => comparerPriorite(a, b, ctx))
  const initiaux = verifierPlan(input).violations
  const unplaced: ResultatReference['unplaced'] = [...proteges].flatMap(operationId => {
    const reasons = initiaux.filter(violation => violation.operationId === operationId)
    return reasons.length > 0 ? [{ operationId, reasons }] : []
  })

  for (const op of ordre) {
    if (proteges.has(op.id)) continue
    let earliest = 0
    const predecessors = [
      ...(op.predecessorId ? [{ id: op.predecessorId, minDelaySeconds: op.minDelaySeconds, completedEndSeconds: undefined }] : []),
      ...(op.predecessors ?? []),
    ]
    for (const predecessor of predecessors) {
      const pred = input.segments.filter(s => s.operationId === predecessor.id)
      const end = pred.length > 0 ? Math.max(...pred.map(s => s.end)) : predecessor.completedEndSeconds
      if (end === undefined) {
        unplaced.push({ operationId: op.id, reasons: [{ code: 'PREDECESSOR_NOT_SCHEDULABLE', detail: `prédécesseur ${predecessor.id} non placé` }] })
        earliest = Number.POSITIVE_INFINITY
        break
      }
      earliest = Math.max(earliest, end + predecessor.minDelaySeconds)
    }
    if (!Number.isFinite(earliest)) continue
    if (op.slotIds.length === 0) {
      unplaced.push({ operationId: op.id, reasons: [{ code: 'NO_ELIGIBLE_RESOURCE', detail: 'aucune ressource éligible' }] })
      continue
    }
    if (op.durationSeconds <= 0) {
      unplaced.push({ operationId: op.id, reasons: [{ code: 'PREDECESSOR_NOT_SCHEDULABLE', detail: 'durée non estimée' }] })
      continue
    }
    // Premier créneau faisable : on balaie les débuts candidats et l'on valide
    // chaque essai avec le vérificateur indépendant avant de le retenir.
    let place = false
    for (const slotId of [...op.slotIds].sort()) {
      if (place) break
      for (const debut of candidatsDebut(input, slotId, earliest)) {
        const segs = essaisPlacementSlot(input, op, slotId, debut)
        if (!segs) continue
        const avec = { ...input, segments: [...input.segments, ...segs] }
        const rapport = verifierPlan(avec)
        if (rapport.ok) {
          input.segments.push(...segs)
          place = true
          break
        }
      }
    }
    if (!place) {
      unplaced.push({ operationId: op.id, reasons: [{ code: 'OUTSIDE_HORIZON', detail: `aucun créneau faisable et vérifié avant l'horizon ${input.horizonSeconds}` }] })
    }
  }

  return { segments: input.segments, unplaced, ordre: ordre.map(o => o.id) }
}
