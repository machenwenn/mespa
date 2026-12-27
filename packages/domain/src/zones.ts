// Zones de stabilité et translation temporelle stricte (REQ-GANTT-003/004, cas HOR-01 et GNT-01).
// Gelée [0, 24 h[, limitée [24 h, 72 h[, libre au-delà, mesurées depuis la référence.

import type { PlanInput, PlanSegment, Violation, ZonesStabilite } from './plan.js'
import { segmentCoveredBy, slotWindows } from './verificateur.js'

export type Zone = 'gelee' | 'limitee' | 'libre'

export const ZONES_INITIALES: ZonesStabilite = { frozenUntilSeconds: 24 * 3600, limitedUntilSeconds: 72 * 3600 }

/** Zone la plus restrictive touchée par un segment [start, end[. */
export function zoneTouchee(start: number, end: number, zones: ZonesStabilite): Zone {
  if (end > 0 && start < zones.frozenUntilSeconds) return 'gelee'
  if (end > zones.frozenUntilSeconds && start < zones.limitedUntilSeconds) return 'limitee'
  return 'libre'
}

/**
 * Translation stricte : l'unité déplacée est l'opération entière, seul le début change.
 * Chaque segment [a,b[ devient [a+δ,b+δ[. Aucun redécoupage, redimensionnement ni
 * changement de ressource : toute incompatibilité rejette la commande entière.
 */
export function translationStricte(
  segmentsOperation: PlanSegment[],
  deltaSeconds: number,
  input: PlanInput,
): { ok: true; segments: PlanSegment[] } | { ok: false; violations: Violation[] } {
  if (!Number.isInteger(deltaSeconds) || deltaSeconds === 0) {
    return { ok: false, violations: [{ code: 'SEGMENT_INVALIDE', detail: 'décalage entier non nul exigé' }] }
  }
  const deplaces = segmentsOperation.map(s => ({ ...s, start: s.start + deltaSeconds, end: s.end + deltaSeconds }))
  const violations: Violation[] = []
  const op = input.operations.find(o => o.id === segmentsOperation[0]?.operationId)
  const autres = input.segments.filter(s => s.operationId !== op?.id)

  for (const s of deplaces) {
    if (s.end <= s.start) violations.push({ code: 'SEGMENT_INVALIDE', operationId: s.operationId, detail: 'durée non positive' })
    if (s.end > input.horizonSeconds) violations.push({ code: 'OUTSIDE_HORIZON', operationId: s.operationId, slotId: s.slotId, detail: `fin ${s.end} au-delà de l'horizon ${input.horizonSeconds}` })
    const windows = slotWindows(input, s.slotId)
    if (windows.length === 0 || !segmentCoveredBy(s, windows)) {
      violations.push({ code: 'CALENDAR_CAPACITY', operationId: s.operationId, slotId: s.slotId, detail: `segment [${s.start},${s.end}[ hors plages ouvertes` })
    }
    // Zone gelée : aucun déplacement ordinaire ; un travail commencé reste fixé.
    if (op && !op.started && zoneTouchee(s.start, s.end, input.zones) === 'gelee' && s.start < input.zones.frozenUntilSeconds) {
      violations.push({ code: 'FROZEN_WINDOW', operationId: s.operationId, detail: `entrée dans la zone gelée [0, ${input.zones.frozenUntilSeconds}[` })
    }
  }
  // Chevauchement avec les autres opérations du même slot.
  for (const s of deplaces) {
    for (const a of autres) {
      if (a.slotId === s.slotId && s.start < a.end && a.start < s.end) {
        violations.push({ code: 'RESOURCE_CAPACITY', operationId: s.operationId, slotId: s.slotId, detail: `chevauchement avec ${a.operationId}` })
      }
    }
  }
  // Précédence : le début déplacé doit respecter le délai minimal après le prédécesseur.
  if (op?.predecessorId !== undefined) {
    const pred = input.segments.find(s => s.operationId === op.predecessorId)
    if (pred && deplaces[0] && deplaces[0].start < pred.end + op.minDelaySeconds) {
      violations.push({ code: 'PREDECESSOR_NOT_SCHEDULABLE', operationId: op.id, detail: `début ${deplaces[0].start} avant fin prédécesseur ${pred.end} + délai ${op.minDelaySeconds}` })
    }
  }
  if (violations.length > 0) return { ok: false, violations }
  return { ok: true, segments: deplaces }
}
