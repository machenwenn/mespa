// Vérificateur indépendant d'un plan (MES-008) : contrôle hors solveur, déterministe.
// Toute violation est expliquée par un code stable (REQ-APS-007). Aucune date inventée.

import type { PlanInput, PlanOperation, PlanSegment, PlageEffectif, ResultatVerification, Violation, WindowSec } from './plan.js'
import { segmentReferenceInchange, zoneTouchee } from './zones.js'
import { analyserEffectifsPlan } from './workforce.js'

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

export function expectedSetupPlan(
  input: PlanInput,
  operation: PlanOperation,
  previousKey: string | null | undefined,
): number | null {
  const base = operation.baseSetupSeconds ?? operation.phaseDurations?.setup ?? operation.setupSeconds
  if (operation.setupKey === undefined || previousKey === undefined) return base
  const rules = input.setupRules ?? []
  if (previousKey !== null) {
    const rule = rules.find(candidate => candidate.fromSetupKey === previousKey && candidate.toSetupKey === operation.setupKey)
    if (rule) return rule.setupSeconds
    return previousKey === operation.setupKey ? 0 : base
  }
  const possible = new Set([
    base,
    0,
    ...rules.filter(candidate => candidate.toSetupKey === operation.setupKey).map(candidate => candidate.setupSeconds),
  ])
  return possible.size === 1 ? [...possible][0]! : null
}

/** Vérifie un plan proposé contre toutes les contraintes dures. */
export function verifierPlan(input: PlanInput): ResultatVerification {
  const violations: Violation[] = []
  const parOperation = new Map<string, PlanSegment[]>()
  const operationsById = new Map(input.operations.map(operation => [operation.id, operation]))
  const windowsBySlot = new Map(input.slots.map(slot => [slot.id, slot.windows]))

  for (const s of input.segments) {
    const o = operationsById.get(s.operationId)
    if (!o) {
      violations.push({ code: 'UNESTIMATED_OPERATION', operationId: s.operationId, detail: 'opération inconnue du plan' })
      continue
    }
    if (s.end <= s.start) violations.push({ code: 'SEGMENT_INVALIDE', operationId: s.operationId, detail: 'durée non positive' })
    if (!o.slotIds.includes(s.slotId)) violations.push({ code: 'NO_ELIGIBLE_RESOURCE', operationId: s.operationId, slotId: s.slotId, detail: 'slot non éligible' })
    if (s.end > input.horizonSeconds) violations.push({ code: 'OUTSIDE_HORIZON', operationId: s.operationId, detail: `fin ${s.end} > horizon ${input.horizonSeconds}` })
    const debutCalendre = o.started ? Math.max(0, s.start) : s.start
    if (!segmentCoveredBy({ start: debutCalendre, end: s.end }, windowsBySlot.get(s.slotId) ?? [])) {
      violations.push({ code: 'CALENDAR_CAPACITY', operationId: s.operationId, slotId: s.slotId, detail: 'segment hors plages ouvertes' })
    }
    if ((o.started || o.locked) && o.referenceSegments && o.referenceSegments.length > 0 && !segmentReferenceInchange(o, s)) {
      violations.push({ code: 'LOCK_CONFLICT', operationId: s.operationId, detail: 'segment engagé modifié sans retrait autorisé' })
    }
    // Verrou : le placement conservé doit être respecté.
    if (o.locked) {
      const meme = o.locked.slotId === undefined || o.locked.slotId === s.slotId
      const memePlage = s.start >= o.locked.start && s.end <= o.locked.end
      if (!meme || !memePlage) violations.push({ code: 'LOCK_CONFLICT', operationId: s.operationId, detail: 'placement contraire au verrou' })
    }
    if (!o.started && !o.locked && zoneTouchee(s.start, s.end, input.zones) === 'gelee' && s.start < input.zones.frozenUntilSeconds && !segmentReferenceInchange(o, s)) {
      violations.push({ code: 'FROZEN_WINDOW', operationId: s.operationId, detail: 'segment nouveau ou modifié en zone gelée' })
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
    const envelopes = new Map<string, { operationId: string; start: number; end: number; segments: PlanSegment[] }>()
    for (const segment of liste) {
      const key = `${segment.operationId}:${segment.slotId}`
      const current = envelopes.get(key) ?? { operationId: segment.operationId, start: segment.start, end: segment.end, segments: [] }
      current.start = Math.min(current.start, segment.start)
      current.end = Math.max(current.end, segment.end)
      current.segments.push(segment)
      envelopes.set(key, current)
    }
    const ordered = [...envelopes.values()].sort((a, b) => a.start - b.start || a.end - b.end || a.operationId.localeCompare(b.operationId))
    for (let index = 1; index < ordered.length; index += 1) {
      const current = ordered[index]!
      const previous = ordered[index - 1]!
      const operation = operationsById.get(current.operationId)
      if (!operation) continue
      const previousOperation = operationsById.get(previous.operationId)
      const phasesAllocated = current.segments.every(segment => segment.phases)
      const phasesKnown = phasesAllocated || operation.phaseDurations !== undefined
      if (operation.setupKey !== undefined && phasesKnown) {
        const expected = expectedSetupPlan(input, operation, previousOperation?.setupKey ?? null)
        const observed = phasesAllocated
          ? current.segments.reduce((total, segment) => total + (segment.phases?.setup ?? 0), 0)
          : operation.phaseDurations?.setup ?? 0
        if (expected === null || observed !== expected) {
          violations.push({ code: 'SETUP_CONFLICT', slotId, operationId: operation.id, detail: `réglage observé ${observed} s au lieu de ${expected ?? 'ambiguous'} s` })
        }
      } else if (previousOperation && previousOperation.setupKey !== operation.setupKey) {
        const gap = current.start - previous.end
        if (gap < operation.setupSeconds) {
          violations.push({ code: 'SETUP_CONFLICT', slotId, operationId: operation.id, detail: `réglage ${operation.setupSeconds} s non couvert par l'écart ${gap} s` })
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
        violations.push({ code: 'PREDECESSOR_NOT_SCHEDULABLE', operationId: o.id, predecessorId: predecesseur.id, detail: `prédécesseur ${predecesseur.id} non placé ou sans borne terminée` })
        continue
      }
      if (debut < finPred + predecesseur.minDelaySeconds) {
        violations.push({ code: 'PREDECESSOR_NOT_SCHEDULABLE', operationId: o.id, predecessorId: predecesseur.id, detail: `début ${debut} < fin prédécesseur ${finPred} + délai ${predecesseur.minDelaySeconds}` })
      }
      if (predecesseur.maxDelaySeconds !== undefined && debut > finPred + predecesseur.maxDelaySeconds) {
        violations.push({ code: 'PREDECESSOR_NOT_SCHEDULABLE', operationId: o.id, predecessorId: predecesseur.id, detail: `début ${debut} > fin prédécesseur ${finPred} + délai maximal ${predecesseur.maxDelaySeconds}` })
      }
    }
  }

  violations.push(...analyserEffectifsPlan(input).violations)

  // Durée des segments = charge de l'opération (une seule fois, même multisegment).
  for (const [operationId, segs] of parOperation) {
    const o = operationsById.get(operationId)
    if (!o) continue
    const duree = segs.reduce((s, x) => s + (x.end - x.start), 0)
    const setupRecalcule = o.setupKey !== undefined && o.phaseDurations && segs.every(segment => segment.phases)
      ? segs.reduce((sum, segment) => sum + segment.phases!.setup, 0) - o.phaseDurations.setup
      : 0
    const chargeAttendue = o.durationSeconds + setupRecalcule
    if (duree !== chargeAttendue) {
      violations.push({ code: 'SEGMENT_INVALIDE', operationId, detail: `durée ${duree} ≠ charge ${chargeAttendue}` })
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

export {
  SOLUTION_CONTROLLER_VERSION,
  solutionResultFingerprint,
  verifyOriginalSolution,
  verifyPersistedSolution,
} from './verification-original.js'
export { normalizeWindows, subtractWindow } from './verification-shared.js'
