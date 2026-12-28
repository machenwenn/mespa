import { canonicalize, type SimulationInput, type VerificationViolation } from '@mespa/contracts'

import type { PhaseSeconds, PlanSegment } from './plan.js'
import { verifyStructureAndPhysical } from './verification-physical.js'
import {
  buildOriginalContext,
  buildPlanInput,
  emptyPhases,
  segmentKey,
  sortedViolations,
  sumPhases,
  type AddViolation,
  type RawResult,
  type RawSegment,
  type RawState,
} from './verification-shared.js'
import { analyserEffectifsPlan } from './workforce.js'

function phasesTotales(segments: RawSegment[]): PhaseSeconds {
  return sumPhases(segments) ?? emptyPhases()
}

export function verifierRecompositionOriginal(
  originale: SimulationInput,
  workOrderIds: string[],
  segmentsRecomposes: PlanSegment[],
): VerificationViolation[] {
  const selection = new Set(workOrderIds)
  const input: SimulationInput = {
    ...originale,
    selection: [...selection].sort(),
    workOrders: originale.workOrders.map(order => ({ ...order, selected: selection.has(order.id) })),
  }
  const context = buildOriginalContext(input)
  const violations: VerificationViolation[] = []
  const add: AddViolation = (code, entity, entityId, detail, target = {}) => {
    violations.push({ code, entity, entityId, detail, ...target })
  }
  const proposed: RawSegment[] = []
  const actualKeys: string[] = []
  for (const segment of segmentsRecomposes) {
    const operation = context.operations.get(segment.operationId)
    const reservation = context.reservations.find(candidate =>
      candidate.operationId === segment.operationId && candidate.slotId === segment.slotId &&
      candidate.start === segment.start && candidate.end === segment.end,
    )
    const orderId = operation?.order.id ?? reservation?.orderId
    const resourceId = context.slots.get(segment.slotId)?.resourceId
    if (!orderId || !resourceId || (!operation?.selected && !reservation)) {
      add('RESERVATION_MISMATCH', 'segment', segment.operationId, 'segment recomposé absent des propositions ou réservations originales', {
        operationId: segment.operationId,
        orderId,
        slotId: segment.slotId,
        interval: { start: segment.start, end: segment.end },
      })
      continue
    }
    const fixed = operation?.selected ? operation.fixed : true
    const raw: RawSegment = {
      index: 0,
      operationId: segment.operationId,
      orderId,
      slotId: segment.slotId,
      resourceId,
      start: segment.start,
      end: segment.end,
      phases: segment.phases ?? null,
      fixed,
    }
    actualKeys.push(segmentKey(raw))
    if (operation?.selected) proposed.push(raw)
  }
  proposed.sort((a, b) => a.start - b.start || a.end - b.end || a.operationId.localeCompare(b.operationId))
  proposed.forEach((segment, index) => { segment.index = index })
  const reservations: RawSegment[] = context.reservations.map((reservation, index) => ({
    index,
    operationId: reservation.operationId,
    orderId: reservation.orderId,
    slotId: reservation.slotId,
    resourceId: reservation.resourceId,
    start: reservation.start,
    end: reservation.end,
    phases: reservation.phases ?? null,
    fixed: true,
  }))
  const expectedKeys = [...proposed, ...reservations].map(segment => segmentKey(segment)).sort()
  if (canonicalize(actualKeys.sort()) !== canonicalize(expectedKeys)) {
    add('RESERVATION_MISMATCH', 'result', input.inputId, 'le plan recomposé ne conserve pas exactement les réservations et propositions attendues', {
      expected: expectedKeys,
      observed: actualKeys.sort(),
    })
  }

  const states = new Map<string, RawState>()
  const unplaced = new Map<string, { code: string; detail: string }[]>()
  for (const operationId of context.expectedIds) {
    const operation = context.operations.get(operationId)!
    const segments = proposed.filter(segment => segment.operationId === operationId)
    if (segments.length === 0) {
      states.set(operationId, {
        operationId,
        orderId: operation.order.id,
        placed: false,
        setupSeconds: 0,
        durationSeconds: 0,
        phases: emptyPhases(),
      })
      unplaced.set(operationId, [{ code: 'RESOURCE_CAPACITY', detail: 'aucun segment dans la sélection recomposée' }])
      continue
    }
    const phases = phasesTotales(segments)
    states.set(operationId, {
      operationId,
      orderId: operation.order.id,
      placed: true,
      slotId: segments[0]!.slotId,
      firstStart: Math.min(...segments.map(segment => segment.start)),
      realEnd: Math.max(...segments.map(segment => segment.end)),
      setupSeconds: phases.setup,
      durationSeconds: segments.reduce((total, segment) => total + segment.end - segment.start, 0),
      phases,
    })
  }
  const unsupportedConstraints = [...context.operations.values()]
    .filter(operation => operation.selected && operation.phases.unallocated > 0)
    .map(() => 'remaining-phase-allocation')
  const plan = buildPlanInput(context, proposed, reservations)
  const analysis = analyserEffectifsPlan(plan.input, plan.committed)
  const raw: RawResult = {
    value: { unsupportedConstraints: [...new Set(unsupportedConstraints)].sort(), workforce: analysis.groups },
    status: 'FEASIBLE',
    segments: proposed,
    reservations,
    states,
    unplaced,
  }
  const physical = verifyStructureAndPhysical(context, raw, add)
  if (!physical.complete && violations.length === 0) {
    add('COMPLETENESS_MISMATCH', 'result', input.inputId, 'le plan recomposé est incomplet')
  }
  return sortedViolations(violations)
}
