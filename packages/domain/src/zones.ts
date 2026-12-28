// Zones de stabilité et translation temporelle stricte (REQ-GANTT-003/004, cas HOR-01 et GNT-01).
// Gelée [0, 24 h[, limitée [24 h, 72 h[, libre au-delà, mesurées depuis la référence.

import type { PlanInput, PlanOperation, PlanSegment, Violation, ZonesStabilite } from './plan.js'
import { segmentCoveredBy, slotWindows } from './verificateur.js'

export type Zone = 'gelee' | 'limitee' | 'libre'

export const ZONES_INITIALES: ZonesStabilite = { frozenUntilSeconds: 24 * 3600, limitedUntilSeconds: 72 * 3600 }

/** Zone la plus restrictive touchée par un segment [start, end[. */
export function zoneTouchee(start: number, end: number, zones: ZonesStabilite): Zone {
  if (end > 0 && start < zones.frozenUntilSeconds) return 'gelee'
  if (end > zones.frozenUntilSeconds && start < zones.limitedUntilSeconds) return 'limitee'
  return 'libre'
}

export function zoneDeplacement(
  anciens: { start: number; end: number }[],
  nouveaux: { start: number; end: number }[],
  zones: ZonesStabilite,
): Zone {
  const touchees = [...anciens, ...nouveaux].map(segment => zoneTouchee(segment.start, segment.end, zones))
  if (touchees.includes('gelee')) return 'gelee'
  if (touchees.includes('limitee')) return 'limitee'
  return 'libre'
}

export function segmentReferenceInchange(operation: PlanOperation, segment: PlanSegment): boolean {
  return (operation.referenceSegments ?? []).some(reference =>
    reference.slotId === segment.slotId && reference.start === segment.start && reference.end === segment.end,
  )
}

export function operationToucheParLeGel(operation: PlanOperation, zones: ZonesStabilite): boolean {
  return (operation.referenceSegments ?? []).some(segment => zoneTouchee(segment.start, segment.end, zones) === 'gelee')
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
  if (op?.started || op?.locked) {
    violations.push({ code: 'LOCK_CONFLICT', operationId: op.id, detail: 'un encours ou un verrou ne peut pas être déplacé sans retrait autorisé' })
  }
  if (zoneDeplacement(segmentsOperation, deplaces, input.zones) === 'gelee') {
    violations.push({ code: 'FROZEN_WINDOW', operationId: segmentsOperation[0]?.operationId, detail: 'la zone la plus restrictive des anciens et nouveaux segments est gelée' })
  }

  for (const s of deplaces) {
    if (s.end <= s.start) violations.push({ code: 'SEGMENT_INVALIDE', operationId: s.operationId, detail: 'durée non positive' })
    if (s.end > input.horizonSeconds) violations.push({ code: 'OUTSIDE_HORIZON', operationId: s.operationId, slotId: s.slotId, detail: `fin ${s.end} au-delà de l'horizon ${input.horizonSeconds}` })
    const windows = slotWindows(input, s.slotId)
    if (windows.length === 0 || !segmentCoveredBy(s, windows)) {
      violations.push({ code: 'CALENDAR_CAPACITY', operationId: s.operationId, slotId: s.slotId, detail: `segment [${s.start},${s.end}[ hors plages ouvertes` })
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
