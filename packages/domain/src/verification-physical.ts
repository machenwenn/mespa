import { canonicalize } from '@mespa/contracts'

import { analyserEffectifsPlan } from './workforce.js'
import type { AddViolation, OriginalContext, RawResult, RawSegment } from './verification-shared.js'
import {
  buildPlanInput,
  covered,
  emptyPhases,
  expectedSetup,
  normalizeWorkforce,
  relative,
  segmentKey,
  sumPhases,
} from './verification-shared.js'

interface Envelope {
  operationId: string
  orderId: string
  sectionId: string
  slotId: string
  start: number
  end: number
  setupKey?: string
  baseSetup: number
  observedSetup: number
  segments: RawSegment[]
}

export function verifyStructureAndPhysical(
  context: OriginalContext,
  raw: RawResult,
  add: AddViolation,
): { complete: boolean } {
  const { input } = context
  const allSegments = [...raw.segments, ...raw.reservations]
  const seenSegments = new Set<string>()
  for (const segment of allSegments) {
    const key = segmentKey(segment)
    if (seenSegments.has(key)) {
      add('SEGMENT_DUPLICATE', 'segment', `${segment.operationId}:${segment.start}`, 'segment dupliqué dans la sortie brute', {
        operationId: segment.operationId,
        orderId: segment.orderId,
        slotId: segment.slotId,
        interval: { start: segment.start, end: segment.end },
      })
    }
    seenSegments.add(key)
    const slot = context.slots.get(segment.slotId)
    if (!slot || slot.resourceId !== segment.resourceId) {
      add('NO_ELIGIBLE_RESOURCE', 'slot', segment.slotId, 'ressource ou slot inconnu dans la photographie', {
        operationId: segment.operationId,
        slotId: segment.slotId,
        interval: { start: segment.start, end: segment.end },
        expected: slot?.resourceId,
        observed: segment.resourceId,
      })
    }
    if (segment.start < 0) {
      const originalPast = context.reservations.some(reservation =>
        reservation.operationId === segment.operationId && reservation.slotId === segment.slotId &&
        reservation.start === segment.start && reservation.end === segment.end && reservation.started,
      ) || [...context.operations.values()].some(operation => operation.source.started && operation.reference.some(reference =>
        reference.slotId === segment.slotId && reference.start === segment.start && reference.end === segment.end,
      ))
      if (!originalPast) {
        add('OUTSIDE_HORIZON', 'segment', segment.operationId, 'début négatif hors photographie', {
          operationId: segment.operationId,
          slotId: segment.slotId,
          interval: { start: segment.start, end: segment.end },
          expected: 0,
          observed: segment.start,
        })
      }
    }
  }
  const proposedByOperation = new Map<string, RawSegment[]>()
  for (const segment of raw.segments) {
    const list = proposedByOperation.get(segment.operationId) ?? []
    list.push(segment)
    proposedByOperation.set(segment.operationId, list)
    const operation = context.operations.get(segment.operationId)
    if (!operation) {
      add('UNESTIMATED_OPERATION', 'operation', segment.operationId, 'opération inventée dans le résultat', {
        operationId: segment.operationId,
        orderId: segment.orderId,
        slotId: segment.slotId,
      })
      continue
    }
    if (!operation.selected) {
      add('RESERVATION_MISMATCH', 'operation', operation.source.id, 'opération hors périmètre proposée au lieu d’être réservée', {
        operationId: operation.source.id,
        orderId: operation.order.id,
        slotId: segment.slotId,
      })
      continue
    }
    if (operation.order.id !== segment.orderId) {
      add('OPERATION_STATE_MISMATCH', 'operation', operation.source.id, 'OF du segment différent de la photographie', {
        operationId: operation.source.id,
        orderId: operation.order.id,
        expected: operation.order.id,
        observed: segment.orderId,
      })
    }
    if (!operation.source.eligibleSlotIds.includes(segment.slotId)) {
      add('NO_ELIGIBLE_RESOURCE', 'operation', operation.source.id, 'slot ouvert mais inéligible', {
        operationId: operation.source.id,
        orderId: operation.order.id,
        slotId: segment.slotId,
        interval: { start: segment.start, end: segment.end },
        expected: operation.source.eligibleSlotIds,
        observed: segment.slotId,
      })
    }
  }
  const expectedReservationKeys = context.reservations.map(reservation => segmentKey({
    operationId: reservation.operationId,
    orderId: reservation.orderId,
    slotId: reservation.slotId,
    resourceId: reservation.resourceId,
    start: reservation.start,
    end: reservation.end,
    phases: reservation.phases ?? null,
    fixed: true,
  })).sort()
  const observedReservationKeys = raw.reservations.map(segment => segmentKey(segment)).sort()
  if (canonicalize(expectedReservationKeys) !== canonicalize(observedReservationKeys)) {
    add('RESERVATION_MISMATCH', 'result', input.inputId, 'ensemble des réservations originales modifié', {
      expected: expectedReservationKeys,
      observed: observedReservationKeys,
    })
    for (const reservation of context.reservations) {
      const key = segmentKey({
        operationId: reservation.operationId,
        orderId: reservation.orderId,
        slotId: reservation.slotId,
        resourceId: reservation.resourceId,
        start: reservation.start,
        end: reservation.end,
        phases: reservation.phases ?? null,
        fixed: true,
      })
      if (!observedReservationKeys.includes(key)) {
        add('RESERVATION_MISMATCH', 'operation', reservation.operationId, 'réservation originale supprimée ou altérée', {
          operationId: reservation.operationId,
          orderId: reservation.orderId,
          slotId: reservation.slotId,
          interval: { start: reservation.start, end: reservation.end },
          expected: key,
          observed: null,
        })
      }
    }
  }
  for (const reservation of raw.reservations) {
    if (!reservation.fixed) {
      add('RESERVATION_MISMATCH', 'segment', reservation.operationId, 'une réservation doit rester fixe', {
        operationId: reservation.operationId,
        slotId: reservation.slotId,
        interval: { start: reservation.start, end: reservation.end },
        expected: true,
        observed: reservation.fixed,
      })
    }
    const original = context.reservations.find(candidate =>
      candidate.operationId === reservation.operationId && candidate.slotId === reservation.slotId &&
      candidate.start === reservation.start && candidate.end === reservation.end,
    )
    const slot = context.slots.get(reservation.slotId)
    if (original && slot && !original.external && context.operations.get(original.operationId)?.invalidCode === 'LOCK_CONFLICT') continue
    if (slot && !covered({ start: original?.started ? Math.max(0, reservation.start) : reservation.start, end: reservation.end }, slot.windows)) {
      add('CALENDAR_CAPACITY', 'slot', reservation.slotId, 'réservation hors plages ouvertes', {
        operationId: reservation.operationId,
        slotId: reservation.slotId,
        interval: { start: reservation.start, end: reservation.end },
      })
    }
  }
  let complete = raw.status === 'OPTIMAL' || raw.status === 'FEASIBLE'
  for (const operationId of context.expectedIds) {
    const operation = context.operations.get(operationId)!
    const state = raw.states.get(operationId)
    const segments = proposedByOperation.get(operationId) ?? []
    if (!state) {
      add('RESULT_TRUNCATED', 'operation', operationId, 'état d’opération attendu absent', {
        operationId,
        orderId: operation.order.id,
        expected: 'placed ou unplaced avec motif',
        observed: null,
      })
      complete = false
      continue
    }
    if (state.orderId !== operation.order.id) {
      add('OPERATION_STATE_MISMATCH', 'operation', operationId, 'OF de l’état différent de la photographie', {
        operationId,
        orderId: operation.order.id,
        expected: operation.order.id,
        observed: state.orderId,
      })
    }
    const reasons = raw.unplaced.get(operationId) ?? []
    if (!state.placed) {
      complete = false
      if (segments.length > 0) {
        add('OPERATION_STATE_MISMATCH', 'operation', operationId, 'segments présents pour une opération déclarée non placée', {
          operationId,
          orderId: operation.order.id,
          expected: [],
          observed: segments.map(segmentKey),
        })
      }
      if (reasons.length === 0) {
        add('UNPLACED_REASON_MISSING', 'operation', operationId, 'opération non placée sans motif exploitable', {
          operationId,
          orderId: operation.order.id,
        })
      }
      if (operation.fixed) {
        add('LOCK_CONFLICT', 'lock', operationId, 'segment verrouillé ou figé supprimé', {
          operationId,
          orderId: operation.order.id,
          slotId: operation.reference[0]?.slotId,
          interval: operation.reference[0] ? { start: operation.reference[0].start, end: operation.reference[0].end } : undefined,
          expected: operation.reference,
          observed: [],
        })
      }
      if (operation.invalidCode && !reasons.some(reason => reason.code === operation.invalidCode)) {
        add('UNPLACED_REASON_MISSING', 'operation', operationId, 'contradiction dure originale absente des motifs', {
          operationId,
          orderId: operation.order.id,
          expected: operation.invalidCode,
          observed: reasons.map(reason => reason.code),
        })
      }
      continue
    }
    if (reasons.length > 0) {
      add('OPERATION_STATE_MISMATCH', 'operation', operationId, 'opération placée et simultanément non placée', {
        operationId,
        orderId: operation.order.id,
        observed: reasons,
      })
    }
    if (segments.length === 0) {
      add('RESULT_TRUNCATED', 'operation', operationId, 'opération placée sans segment', {
        operationId,
        orderId: operation.order.id,
        expected: 'au moins un segment',
        observed: [],
      })
      complete = false
      continue
    }
    const firstStart = Math.min(...segments.map(segment => segment.start))
    const realEnd = Math.max(...segments.map(segment => segment.end))
    const slotIds = new Set(segments.map(segment => segment.slotId))
    if (state.firstStart !== firstStart || state.realEnd !== realEnd || slotIds.size !== 1 || state.slotId !== [...slotIds][0]) {
      add('OPERATION_STATE_MISMATCH', 'operation', operationId, 'bornes ou slot de l’état incohérents avec les segments', {
        operationId,
        orderId: operation.order.id,
        slotId: state.slotId,
        interval: { start: firstStart, end: realEnd },
        expected: { firstStart, realEnd, slotId: [...slotIds][0] },
        observed: { firstStart: state.firstStart, realEnd: state.realEnd, slotId: state.slotId },
      })
    }
    if (!operation.source.interruptible && segments.length !== 1) {
      add('SEGMENT_INVALIDE', 'operation', operationId, 'opération continue découpée en plusieurs segments', {
        operationId,
        orderId: operation.order.id,
        expected: 1,
        observed: segments.length,
      })
    }
    const orderedSegments = [...segments].sort((a, b) => a.start - b.start || a.end - b.end)
    for (let index = 1; index < orderedSegments.length; index += 1) {
      const previous = orderedSegments[index - 1]!
      const current = orderedSegments[index]!
      if (current.start < previous.end) {
        add('INTERLEAVING', 'operation', operationId, 'segments de la même opération en chevauchement', {
          operationId,
          orderId: operation.order.id,
          slotId: current.slotId,
          interval: { start: current.start, end: Math.min(current.end, previous.end) },
          expected: previous.end,
          observed: current.start,
        })
      }
    }
    for (const segment of segments) {
      const slot = context.slots.get(segment.slotId)
      if (slot && !covered({ start: operation.source.started ? Math.max(0, segment.start) : segment.start, end: segment.end }, slot.windows)) {
        add('CALENDAR_CAPACITY', 'slot', segment.slotId, 'segment traversant un trou non ouvré ou une maintenance', {
          operationId,
          orderId: operation.order.id,
          slotId: segment.slotId,
          interval: { start: segment.start, end: segment.end },
          expected: slot.windows,
          observed: { start: segment.start, end: segment.end },
        })
      }
      if (segment.fixed !== operation.fixed) {
        add('LOCK_CONFLICT', 'operation', operationId, 'caractère fixe du segment altéré', {
          operationId,
          orderId: operation.order.id,
          slotId: segment.slotId,
          interval: { start: segment.start, end: segment.end },
          expected: operation.fixed,
          observed: segment.fixed,
        })
      }
    }
    if (operation.fixed) {
      const expected = operation.reference.map(segment => segmentKey({
        operationId,
        orderId: operation.order.id,
        slotId: segment.slotId,
        resourceId: context.slots.get(segment.slotId)?.resourceId,
        start: segment.start,
        end: segment.end,
        phases: segment.phases ?? null,
        fixed: true,
      })).sort()
      const observed = segments.map(segment => segmentKey(segment)).sort()
      if (canonicalize(expected) !== canonicalize(observed)) {
        add('LOCK_CONFLICT', 'lock', operationId, 'ensemble complet des segments figés modifié', {
          operationId,
          orderId: operation.order.id,
          slotId: operation.reference[0]?.slotId,
          expected,
          observed,
        })
      }
    } else {
      const release = Math.max(0, relative(operation.source.earliestStart, context.referenceMs)!, operation.zones.frozenUntilSeconds)
      if (firstStart < release) {
        const frozen = firstStart < operation.zones.frozenUntilSeconds
        add(frozen ? 'FROZEN_WINDOW' : 'PREDECESSOR_NOT_SCHEDULABLE', 'operation', operationId, 'borne avancée ou gel violé', {
          operationId,
          orderId: operation.order.id,
          slotId: state.slotId,
          interval: { start: firstStart, end: realEnd },
          expected: release,
          observed: firstStart,
        })
      }
    }
    const duration = segments.reduce((sum, segment) => sum + segment.end - segment.start, 0)
    if ((!operation.fixed && duration !== state.durationSeconds) || (operation.fixed && duration < state.durationSeconds)) {
      add('PHASE_DURATION_MISMATCH', 'operation', operationId, 'durée utile des segments altérée', {
        operationId,
        orderId: operation.order.id,
        slotId: state.slotId,
        interval: { start: firstStart, end: realEnd },
        expected: state.durationSeconds,
        observed: duration,
      })
    }
    const observedPhases = sumPhases(segments) ?? emptyPhases()
    const expectedProduction = {
      startup: operation.phases.startup,
      run: operation.phases.run,
      unallocated: operation.phases.unallocated,
    }
    if (
      observedPhases.startup !== expectedProduction.startup ||
      observedPhases.run !== expectedProduction.run ||
      observedPhases.unallocated !== expectedProduction.unallocated ||
      state.phases.startup !== expectedProduction.startup ||
      state.phases.run !== expectedProduction.run ||
      state.phases.unallocated !== expectedProduction.unallocated ||
      observedPhases.setup !== state.setupSeconds ||
      state.phases.setup !== state.setupSeconds
    ) {
      add('PHASE_DURATION_MISMATCH', 'operation', operationId, 'somme ou ordre des phases altéré', {
        operationId,
        orderId: operation.order.id,
        slotId: state.slotId,
        interval: { start: firstStart, end: realEnd },
        expected: { ...expectedProduction, setup: state.setupSeconds },
        observed: observedPhases,
      })
    }
    for (const predecessor of operation.predecessors) {
      const predecessorOperation = context.operations.get(predecessor.id)
      const predecessorState = raw.states.get(predecessor.id)
      const predecessorSegments = proposedByOperation.get(predecessor.id) ?? []
      const predecessorReservations = context.reservations.filter(reservation => reservation.operationId === predecessor.id)
      const end = predecessorState?.placed && predecessorState.realEnd !== undefined
        ? predecessorState.realEnd
        : predecessorSegments.length > 0
          ? Math.max(...predecessorSegments.map(segment => segment.end))
          : predecessorReservations.length > 0
            ? Math.max(...predecessorReservations.map(reservation => reservation.end))
            : predecessor.completedEndSeconds ?? (predecessorOperation?.source.completedAt ? relative(predecessorOperation.source.completedAt, context.referenceMs) : undefined)
      if (end === undefined) {
        add('PREDECESSOR_NOT_SCHEDULABLE', 'operation', operationId, `prédécesseur ${predecessor.id} non résolu`, {
          operationId,
          orderId: operation.order.id,
          interval: { start: firstStart, end: realEnd },
          expected: predecessor.id,
          observed: null,
        })
        continue
      }
      const earliest = end + predecessor.minDelaySeconds
      if (firstStart < earliest) {
        add('PREDECESSOR_NOT_SCHEDULABLE', 'operation', operationId, `arc ${predecessor.id} → ${operationId} : délai minimal violé`, {
          operationId,
          orderId: operation.order.id,
          slotId: state.slotId,
          interval: { start: firstStart, end: realEnd },
          expected: earliest,
          observed: firstStart,
        })
      }
      if (predecessor.maxDelaySeconds !== undefined) {
        const latest = end + predecessor.maxDelaySeconds
        if (firstStart > latest) {
          add('PREDECESSOR_NOT_SCHEDULABLE', 'operation', operationId, `arc ${predecessor.id} → ${operationId} : délai maximal violé`, {
            operationId,
            orderId: operation.order.id,
            slotId: state.slotId,
            interval: { start: firstStart, end: realEnd },
            expected: latest,
            observed: firstStart,
          })
        }
      }
    }
  }
  for (const operationId of raw.states.keys()) {
    if (!context.expectedIds.has(operationId)) {
      add('UNESTIMATED_OPERATION', 'operation', operationId, 'état présent pour une opération hors périmètre', { operationId })
      complete = false
    }
  }
  for (const [operationId, reasons] of raw.unplaced) {
    if (!context.expectedIds.has(operationId)) {
      add('UNESTIMATED_OPERATION', 'operation', operationId, 'motif de non-placement hors périmètre', { operationId })
      complete = false
    }
    if (reasons.length === 0) {
      add('UNPLACED_REASON_MISSING', 'operation', operationId, 'motifs vides', { operationId })
      complete = false
    }
  }
  const unsupported = new Set(Array.isArray(raw.value.unsupportedConstraints) ? raw.value.unsupportedConstraints.filter((value): value is string => typeof value === 'string') : [])
  for (const operation of context.operations.values()) {
    if (operation.selected && operation.phases.unallocated > 0) unsupported.add('remaining-phase-allocation')
  }
  for (const code of [...unsupported].sort()) {
    add('UNSUPPORTED_CONSTRAINT', 'result', code, `contrainte non prise en charge : ${code}`, { expected: [], observed: [code] })
    complete = false
  }
  const plan = buildPlanInput(context, raw.segments, raw.reservations)
  const analysis = analyserEffectifsPlan(plan.input, plan.committed)
  for (const violation of analysis.violations) {
    add(violation.code, violation.poolId ? 'workforcePool' : 'operation', violation.poolId ?? violation.operationId ?? input.inputId, violation.detail, {
      operationId: violation.operationId,
      poolId: violation.poolId,
      slotId: violation.slotId,
      interval: violation.start !== undefined && violation.end !== undefined ? { start: violation.start, end: violation.end } : undefined,
      expected: violation.available,
      observed: violation.demand,
    })
  }
  const expectedWorkforce = analysis.groups
  const observedWorkforce = normalizeWorkforce(raw.value.workforce)
  if (canonicalize(expectedWorkforce) !== canonicalize(observedWorkforce)) {
    const expectedGroups = new Map(expectedWorkforce.map(group => [group.poolId, group]))
    const observedGroups = new Map((Array.isArray(observedWorkforce) ? observedWorkforce : []).map(group => [String((group as Record<string, unknown>).poolId), group]))
    for (const poolId of new Set([...expectedGroups.keys(), ...observedGroups.keys()])) {
      const expected = expectedGroups.get(poolId)
      const observed = observedGroups.get(poolId)
      if (canonicalize(expected) !== canonicalize(observed)) {
        add('WORKFORCE_PROJECTION_MISMATCH', 'workforcePool', poolId, 'projection des effectifs recalculée différemment', {
          poolId,
          expected,
          observed,
        })
      }
    }
  }
  const envelopes = new Map<string, Envelope>()
  for (const segment of allSegments) {
    const operation = context.operations.get(segment.operationId)
    const reservation = context.reservations.find(candidate =>
      candidate.operationId === segment.operationId && candidate.slotId === segment.slotId &&
      candidate.start === segment.start && candidate.end === segment.end,
    )
    const sectionId = operation?.section.id ?? reservation?.sectionId ?? input.sections[0]!.id
    const orderId = operation?.order.id ?? reservation?.orderId ?? segment.orderId
    const key = `${segment.operationId}:${segment.slotId}`
    const current = envelopes.get(key) ?? {
      operationId: segment.operationId,
      orderId,
      sectionId,
      slotId: segment.slotId,
      start: segment.start,
      end: segment.end,
      setupKey: operation?.source.setupKey ?? reservation?.setupKey,
      baseSetup: reservation?.baseSetupSeconds ?? operation?.phases.setup ?? reservation?.setupSeconds ?? 0,
      observedSetup: 0,
      segments: [],
    }
    current.start = Math.min(current.start, segment.start)
    current.end = Math.max(current.end, segment.end)
    current.segments.push(segment)
    current.observedSetup += segment.phases?.setup ?? reservation?.setupSeconds ?? 0
    envelopes.set(key, current)
  }
  const bySlot = new Map<string, Envelope[]>()
  for (const envelope of envelopes.values()) {
    const list = bySlot.get(envelope.slotId) ?? []
    list.push(envelope)
    bySlot.set(envelope.slotId, list)
  }
  for (const [slotId, list] of bySlot) {
    const ordered = [...list].sort((a, b) => a.start - b.start || a.end - b.end || a.operationId.localeCompare(b.operationId))
    for (let index = 0; index < ordered.length; index += 1) {
      const current = ordered[index]!
      const previous = ordered[index - 1]
      if (previous && current.start < previous.end) {
        const interleaving = current.segments.length > 1 || previous.segments.length > 1
        add(interleaving ? 'INTERLEAVING' : 'RESOURCE_CAPACITY', 'slot', slotId, `chevauchement avec ${previous.operationId}`, {
          operationId: current.operationId,
          orderId: current.orderId,
          slotId,
          interval: { start: Math.max(current.start, previous.start), end: Math.min(current.end, previous.end) },
          expected: 'bornes semi-ouvertes sans chevauchement',
          observed: { previous: previous.operationId, current: current.operationId },
        })
      }
      const slot = context.slots.get(slotId)
      const previousKey = previous ? previous.setupKey ?? null : slot?.initialSetupKey
      const expected = expectedSetup(context, current.setupKey, current.baseSetup, previousKey, current.sectionId)
      if (expected === null || current.observedSetup !== expected) {
        add('SETUP_CONFLICT', 'slot', slotId, `réglage du voisin incorrect pour ${current.operationId}`, {
          operationId: current.operationId,
          orderId: current.orderId,
          slotId,
          interval: { start: current.start, end: current.end },
          expected,
          observed: current.observedSetup,
        })
      }
      const operation = context.operations.get(current.operationId)
      const state = raw.states.get(current.operationId)
      if (operation?.selected && state?.placed && expected !== null) {
        const expectedDuration = expected + operation.phases.startup + operation.phases.run + operation.phases.unallocated
        if (!operation.fixed && state.durationSeconds !== expectedDuration) {
          add('PHASE_DURATION_MISMATCH', 'operation', current.operationId, 'durée totale avec réglage voisin incohérente', {
            operationId: current.operationId,
            orderId: current.orderId,
            slotId,
            interval: { start: current.start, end: current.end },
            expected: expectedDuration,
            observed: state.durationSeconds,
          })
        }
      }
    }
  }
  return { complete }
}
