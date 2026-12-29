// Référence déterministe : premier créneau faisable, fin la plus proche, ressource stable
// (REQ-APS-004.2). Point de comparaison obligatoire du solveur — une heuristique seule ne
// clôt pas la tâche APS, mais cette référence sert de borne et d'amorce.

import type { CodeViolation, PlanInput, PlanOperation, PlanSegment } from './plan.js'
import { comparerPriorite, ORDRE_INITIAL, type ContextePriorite } from './priorites.js'
import { expectedSetupPlan, segmentCoveredBy, slotWindows, verifierPlan } from './verificateur.js'
import { operationToucheParLeGel } from './zones.js'
import { analyserEffectifsPlan, repartirPhasesOperation } from './workforce.js'

export interface ResultatReference {
  segments: PlanSegment[]
  unplaced: { operationId: string; reasons: { code: CodeViolation; detail: string }[] }[]
  ordre: string[]
}

function ordonnerOperations(operations: PlanOperation[], ctx: ContextePriorite): PlanOperation[] {
  const byId = new Map(operations.map(operation => [operation.id, operation]))
  const indegree = new Map(operations.map(operation => [operation.id, 0]))
  const successors = new Map<string, string[]>()
  for (const operation of operations) {
    const predecessors = new Set([
      ...(operation.predecessorId ? [operation.predecessorId] : []),
      ...(operation.predecessors ?? []).map(predecessor => predecessor.id),
    ])
    for (const predecessorId of predecessors) {
      if (predecessorId === operation.id || !byId.has(predecessorId)) continue
      indegree.set(operation.id, indegree.get(operation.id)! + 1)
      const list = successors.get(predecessorId) ?? []
      list.push(operation.id)
      successors.set(predecessorId, list)
    }
  }
  const ready = operations.filter(operation => indegree.get(operation.id) === 0)
  const result: PlanOperation[] = []
  const ordered = new Set<string>()
  while (ready.length > 0) {
    ready.sort((a, b) => comparerPriorite(a, b, ctx))
    const operation = ready.shift()!
    result.push(operation)
    ordered.add(operation.id)
    for (const successorId of successors.get(operation.id) ?? []) {
      const degree = indegree.get(successorId)! - 1
      indegree.set(successorId, degree)
      if (degree === 0) ready.push(byId.get(successorId)!)
    }
  }
  if (ordered.size !== operations.length) {
    result.push(...operations.filter(operation => !ordered.has(operation.id)).sort((a, b) => comparerPriorite(a, b, ctx)))
  }
  return result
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

function essaisPlacementSlot(
  input: PlanInput,
  op: PlanOperation,
  slotId: string,
  debut: number,
  expectedSetup: number,
): PlanSegment[] | null {
  const windows = slotWindows(input, slotId)
  if (windows.length === 0) return null
  const baseSetup = op.baseSetupSeconds ?? op.phaseDurations?.setup ?? op.setupSeconds
  const adjusted: PlanOperation = {
    ...op,
    durationSeconds: op.durationSeconds - baseSetup + expectedSetup,
    setupSeconds: expectedSetup,
    phaseDurations: op.phaseDurations ? { ...op.phaseDurations, setup: expectedSetup } : undefined,
  }
  if (adjusted.durationSeconds <= 0) return null
  if (op.interruptible) {
    let reste = adjusted.durationSeconds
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
      const reparti = repartirPhasesOperation(adjusted, segs, expectedSetup !== baseSetup)
      return reparti.ok ? reparti.segments : null
    }
    return null
  }
  const fin = debut + adjusted.durationSeconds
  if (fin > input.horizonSeconds) return null
  if (!segmentCoveredBy({ start: debut, end: fin }, windows)) return null
  const reparti = repartirPhasesOperation(adjusted, [{ operationId: op.id, slotId, start: debut, end: fin }], expectedSetup !== baseSetup)
  return reparti.ok ? reparti.segments : null
}

interface EnvelopeReference {
  operationId: string
  slotId: string
  start: number
  end: number
}

function ajouterEnveloppes(envelopesBySlot: Map<string, EnvelopeReference[]>, segments: PlanSegment[]): void {
  const envelopes = new Map<string, EnvelopeReference>()
  for (const segment of segments) {
    const key = `${segment.operationId}:${segment.slotId}`
    const current = envelopes.get(key) ?? {
      operationId: segment.operationId,
      slotId: segment.slotId,
      start: segment.start,
      end: segment.end,
    }
    current.start = Math.min(current.start, segment.start)
    current.end = Math.max(current.end, segment.end)
    envelopes.set(key, current)
  }
  for (const envelope of envelopes.values()) {
    const list = envelopesBySlot.get(envelope.slotId) ?? []
    list.push(envelope)
    envelopesBySlot.set(envelope.slotId, list)
  }
}

function clePrecedente(
  envelopes: EnvelopeReference[],
  operationsById: Map<string, PlanOperation>,
  slot: PlanInput['slots'][number],
  start: number,
): string | null | undefined {
  let previous: EnvelopeReference | undefined
  for (const envelope of envelopes) {
    if (envelope.start >= start) continue
    if (!previous || envelope.start > previous.start ||
      (envelope.start === previous.start && (envelope.end > previous.end ||
        (envelope.end === previous.end && envelope.operationId.localeCompare(previous.operationId) > 0)))) {
      previous = envelope
    }
  }
  return previous ? operationsById.get(previous.operationId)?.setupKey ?? null : slot.initialSetupKey ?? undefined
}

function ajoutEffectifInvalide(
  input: PlanInput,
  operation: PlanOperation,
  segments: PlanSegment[],
  operationsById: Map<string, PlanOperation>,
): boolean {
  const poolIds = new Set([
    ...operation.workforce.map(need => need.poolId),
    ...(operation.workforcePhases ?? []).map(need => need.poolId),
  ])
  if (poolIds.size === 0) return false
  const start = Math.min(...segments.map(segment => segment.start))
  const end = Math.max(...segments.map(segment => segment.end))
  const operations = new Map<string, PlanOperation>([[operation.id, operation]])
  const retained = [...segments]
  for (const segment of input.segments) {
    if (segment.start >= end || segment.end <= start || segment.operationId === operation.id) continue
    const existing = operationsById.get(segment.operationId)
    if (!existing) continue
    const needs = [...existing.workforce, ...(existing.workforcePhases ?? [])]
    if (!needs.some(need => poolIds.has(need.poolId))) continue
    if (!operations.has(existing.id)) {
      operations.set(existing.id, {
        ...existing,
        phaseDurations: undefined,
        workforce: existing.workforce.filter(need => poolIds.has(need.poolId)),
        workforcePhases: existing.workforcePhases?.filter(need => poolIds.has(need.poolId)),
      })
    }
    retained.push(segment)
  }
  const analysis = analyserEffectifsPlan({
    horizonSeconds: input.horizonSeconds,
    operations: [...operations.values()],
    slots: [],
    segments: retained,
    workforcePools: input.workforcePools.filter(pool => poolIds.has(pool.poolId)),
    zones: input.zones,
    nowSeconds: input.nowSeconds,
  })
  return analysis.violations.some(violation => violation.code === 'WORKFORCE_CAPACITY' || violation.code === 'WORKFORCE_UNKNOWN')
}

/**
 * Construit un plan de référence déterministe. L'entrée est enrichie au fur et à mesure :
 * on vérifie chaque placement avec le vérificateur indépendant avant de le retenir.
 * Le mode initial autorise seulement l'exception de gel propre à cette affectation.
 */
export function construireReference(
  base: Omit<PlanInput, 'segments'>,
  ctx: ContextePriorite = { ordre: ORDRE_INITIAL, finAuPlusTot: () => Number.POSITIVE_INFINITY },
  options: { initialAssignment?: boolean } = {},
): ResultatReference {
  const verifierPlacement = (input: PlanInput) => {
    const rapport = verifierPlan(input)
    const violations = options.initialAssignment
      ? rapport.violations.filter(violation => violation.code !== 'FROZEN_WINDOW')
      : rapport.violations
    return { ok: violations.length === 0, violations }
  }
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
  const segmentsBySlot = new Map<string, PlanSegment[]>()
  for (const segment of segmentsInitiaux) {
    const segments = segmentsBySlot.get(segment.slotId) ?? []
    segments.push(segment)
    segmentsBySlot.set(segment.slotId, segments)
  }
  const envelopesBySlot = new Map<string, EnvelopeReference[]>()
  ajouterEnveloppes(envelopesBySlot, segmentsInitiaux)
  const operationsById = new Map(base.operations.map(operation => [operation.id, operation]))
  const slotsById = new Map(base.slots.map(slot => [slot.id, slot]))
  const ordre = ordonnerOperations(base.operations, ctx)
  const initiaux = verifierPlacement(input).violations
  const unplaced: ResultatReference['unplaced'] = [...proteges].flatMap(operationId => {
    const reasons = initiaux.filter(violation => violation.operationId === operationId)
    return reasons.length > 0 ? [{ operationId, reasons }] : []
  })
  const predecesseursAbsentsInitiaux = new Set(initiaux.filter(violation => {
    if (violation.code !== 'PREDECESSOR_NOT_SCHEDULABLE' || !violation.operationId || !violation.predecessorId) return false
    const operation = operationsById.get(violation.operationId)
    const predecessor = [
      ...(operation?.predecessorId ? [{ id: operation.predecessorId, completedEndSeconds: undefined }] : []),
      ...(operation?.predecessors ?? []),
    ].find(candidate => candidate.id === violation.predecessorId)
    if (!predecessor) return false
    return predecessor.completedEndSeconds === undefined && !segmentsInitiaux.some(segment => segment.operationId === predecessor.id)
  }).map(violation => JSON.stringify(violation)))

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
      const occupied = segmentsBySlot.get(slotId) ?? []
      const envelopes = envelopesBySlot.get(slotId) ?? []
      for (const debut of candidatsDebut(input, slotId, earliest)) {
        const previousKey = clePrecedente(envelopes, operationsById, slotsById.get(slotId)!, debut)
        const expectedSetup = expectedSetupPlan(input, op, previousKey)
        if (expectedSetup === null) continue
        const segs = essaisPlacementSlot(input, op, slotId, debut, expectedSetup)
        if (!segs) continue
        if (segs.some(candidate => occupied.some(segment => candidate.start < segment.end && segment.start < candidate.end))) continue
        if (ajoutEffectifInvalide(input, op, segs, operationsById)) continue
        const avec = { ...input, segments: [...input.segments, ...segs] }
        const rapport = verifierPlacement(avec)
        const nouvellesViolations = rapport.violations.filter(violation => !predecesseursAbsentsInitiaux.has(JSON.stringify(violation)))
        if (nouvellesViolations.length === 0) {
          input.segments.push(...segs)
          occupied.push(...segs)
          segmentsBySlot.set(slotId, occupied)
          ajouterEnveloppes(envelopesBySlot, segs)
          place = true
          break
        }
      }
    }
    if (!place) {
      unplaced.push({ operationId: op.id, reasons: [{ code: 'OUTSIDE_HORIZON', detail: `aucun créneau faisable et vérifié avant l'horizon ${input.horizonSeconds}` }] })
    }
  }

  const violationsFinales = verifierPlacement(input).violations
  const unplacedFinaux = unplaced.filter(entry => {
    const placed = input.segments.some(segment => segment.operationId === entry.operationId)
    return !placed || violationsFinales.some(violation => violation.operationId === entry.operationId)
  })
  return { segments: input.segments, unplaced: unplacedFinaux, ordre: ordre.map(o => o.id) }
}
