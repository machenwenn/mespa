import { canonicalize } from '@mespa/contracts'

import type { PlanOperation, PlanSegment, ZonesStabilite } from './plan.js'
import { evaluerPrioritesOrders, type OrderPriorityData } from './priorites.js'
import { construireReference } from './reference.js'
import type { AddViolation, OriginalContext, RawResult } from './verification-shared.js'
import { buildPlanInput, relative } from './verification-shared.js'
import { zoneDeplacement } from './zones.js'

export function verifyPriorityAndIndicators(
  context: OriginalContext,
  raw: RawResult,
  add: AddViolation,
): { complete: boolean } {
  const { input } = context
  const plan = buildPlanInput(context, [], [])
  const baseOperations = plan.input.operations
  const sectionByOrder = new Map(input.workOrders.map(order => [
    order.id,
    input.sections.find(section => section.id === order.sectionId)!,
  ]))
  const hardIds = new Set<string>()
  for (const operation of context.operations.values()) {
    if (!operation.selected) {
      if (operation.reference.length > 0) hardIds.add(operation.source.id)
      continue
    }
    if (operation.fixed) hardIds.add(operation.source.id)
  }
  for (const reservation of context.reservations) hardIds.add(reservation.operationId)
  const base = (operations: PlanOperation[]) => ({
    horizonSeconds: input.horizonSeconds,
    operations: [...new Map(operations.map(operation => [operation.id, operation])).values()],
    slots: plan.input.slots,
    setupRules: plan.input.setupRules,
    workforcePools: plan.input.workforcePools,
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 } as ZonesStabilite,
    nowSeconds: 0,
  })
  const referenceOperations = baseOperations.map(operation =>
    context.operations.get(operation.id)?.fixed ? { ...operation, started: true } : operation,
  )
  const selectedOrderIds = [...new Set([...context.operations.values()].filter(operation => operation.selected).map(operation => operation.order.id))].sort()
  const earliestFinishes = new Map<string, number>()
  for (const orderId of selectedOrderIds) {
    const own = referenceOperations.filter(operation => operation.orderId === orderId)
    const ownIds = new Set(own.map(operation => operation.id))
    const hard = referenceOperations.filter(operation => hardIds.has(operation.id))
    const executable = own.filter(operation => !hardIds.has(operation.id))
    const result = construireReference(base([...hard, ...executable]))
    const segments = result.segments.filter(segment => ownIds.has(segment.operationId))
    const complete = ownIds.size > 0 && [...ownIds].every(operationId => segments.some(segment => segment.operationId === operationId))
    if (complete && segments.length > 0) earliestFinishes.set(orderId, Math.max(...segments.map(segment => segment.end)))
  }
  const priorityData = new Map<string, OrderPriorityData>()
  for (const orderId of selectedOrderIds) {
    const order = input.workOrders.find(candidate => candidate.id === orderId)!
    const own = [...context.operations.values()].filter(operation => operation.selected && operation.order.id === orderId)
    const hypothesis = [...input.parameters.hypotheses].reverse().find(candidate => candidate.kind === 'urgency' && candidate.workOrderId === orderId)
    const urgency = order.urgency
    priorityData.set(orderId, {
      id: orderId,
      started: own.some(operation => operation.source.started),
      locked: input.locks.some(lock => own.some(operation => operation.source.id === lock.operationId)),
      dueSeconds: relative(order.dueDate, context.referenceMs),
      createdSeconds: relative(order.createdAt, context.referenceMs)!,
      referenceSeconds: 0,
      horizonSeconds: input.horizonSeconds,
      earliestFinishSeconds: earliestFinishes.get(orderId),
      urgency: {
        declared: hypothesis !== undefined || urgency?.declared === true,
        validUntilSeconds: hypothesis ? relative(hypothesis.validUntil, context.referenceMs) : relative(urgency?.validUntil, context.referenceMs),
        weight: hypothesis?.weight ?? urgency?.weight,
      },
    })
  }
  const explanations = input.sections.flatMap(section =>
    evaluerPrioritesOrders(
      selectedOrderIds.filter(orderId => sectionByOrder.get(orderId)?.id === section.id).map(orderId => priorityData.get(orderId)!),
      section.priorities,
    ),
  )
  const priorityByOrder = new Map(explanations.map(explanation => [explanation.orderId, explanation]))
  const compareOrders = (a: PlanOperation, b: PlanOperation): number => {
    const rankA = priorityByOrder.get(a.orderId)?.startingRank ?? Number.MAX_SAFE_INTEGER
    const rankB = priorityByOrder.get(b.orderId)?.startingRank ?? Number.MAX_SAFE_INTEGER
    const sectionA = sectionByOrder.get(a.orderId)?.id ?? ''
    const sectionB = sectionByOrder.get(b.orderId)?.id ?? ''
    return rankA - rankB || sectionA.localeCompare(sectionB) || a.orderId.localeCompare(b.orderId) || a.id.localeCompare(b.id)
  }
  const reference = construireReference(base(referenceOperations), {
    ordre: [],
    finAuPlusTot: () => Number.POSITIVE_INFINITY,
    comparer: compareOrders,
  })
  const referenceByOperation = new Map<string, PlanSegment[]>()
  for (const segment of reference.segments) {
    const list = referenceByOperation.get(segment.operationId) ?? []
    list.push(segment)
    referenceByOperation.set(segment.operationId, list)
  }
  const completeByOrder = new Map<string, boolean>()
  const endByOrder = new Map<string, number>()
  const firstByOrder = new Map<string, number>()
  for (const orderId of selectedOrderIds) {
    const operations = [...context.operations.values()].filter(operation => operation.selected && operation.order.id === orderId)
    const complete = operations.length > 0 && operations.every(operation => raw.states.get(operation.source.id)?.placed === true)
    completeByOrder.set(orderId, complete)
    const states = operations.flatMap(operation => {
      const state = raw.states.get(operation.source.id)
      return state?.placed ? [state] : []
    })
    const firstStarts = states.flatMap(state => state.firstStart === undefined ? [] : [state.firstStart])
    const realEnds = states.flatMap(state => state.realEnd === undefined ? [] : [state.realEnd])
    if (firstStarts.length > 0) firstByOrder.set(orderId, Math.min(...firstStarts))
    if (complete && realEnds.length > 0) endByOrder.set(orderId, Math.max(...realEnds))
  }
  const referenceCompleteByOrder = new Map<string, boolean>()
  const referenceEndByOrder = new Map<string, number>()
  const referenceStartByOrder = new Map<string, number>()
  for (const orderId of selectedOrderIds) {
    const operationIds = [...context.operations.values()].filter(operation => operation.selected && operation.order.id === orderId).map(operation => operation.source.id)
    const segments = operationIds.flatMap(operationId => referenceByOperation.get(operationId) ?? [])
    const complete = operationIds.length > 0 && operationIds.every(operationId => (referenceByOperation.get(operationId) ?? []).length > 0)
    referenceCompleteByOrder.set(orderId, complete)
    if (segments.length > 0) {
      referenceStartByOrder.set(orderId, Math.min(...segments.map(segment => segment.start)))
      if (complete) referenceEndByOrder.set(orderId, Math.max(...segments.map(segment => segment.end)))
    }
  }
  const stability = [...context.operations.values()].filter(operation => operation.selected && operation.reference.length > 0).flatMap(operation => {
    const references = operation.reference
    const state = raw.states.get(operation.source.id)
    const referenceStart = Math.min(...references.map(segment => segment.start))
    const referenceEnd = Math.max(...references.map(segment => segment.end))
    const referenceSlot = [...references.map(segment => segment.slotId)].sort()[0]!
    const placed = state?.placed === true && state.firstStart !== undefined && state.realEnd !== undefined
    const after = placed ? [{ start: state.firstStart!, end: state.realEnd! }] : []
    const zone = zoneDeplacement(references, after, operation.zones)
    const changed = !placed || state!.slotId !== referenceSlot || state!.firstStart !== referenceStart || state!.realEnd !== referenceEnd
    const slotChanged = !placed || state!.slotId !== referenceSlot
    const maximumShift = Math.max(1, Math.abs(input.horizonSeconds - referenceStart), Math.abs(referenceStart), Math.abs(input.horizonSeconds - referenceEnd), Math.abs(referenceEnd))
    const shift = placed ? Math.abs(state!.firstStart! - referenceStart) : maximumShift
    const limited = zone === 'limitee'
    const operationPenalty = changed && limited ? 1 : 0
    const slotPenalty = slotChanged && limited ? 10 : 0
    const shiftPenalty = limited ? shift : 0
    if (zone === 'gelee' && changed) {
      add('FROZEN_WINDOW', 'operation', operation.source.id, 'déplacement interdit en zone gelée', {
        operationId: operation.source.id,
        orderId: operation.order.id,
        slotId: state?.slotId,
        expected: references,
        observed: after,
      })
    }
    return [{
      operationId: operation.source.id,
      orderId: operation.order.id,
      zone,
      changed,
      slotChanged,
      shiftSeconds: shift,
      operationPenalty,
      slotPenalty,
      shiftPenalty,
      totalPenalty: operationPenalty + slotPenalty + shiftPenalty,
      referenceSlotId: referenceSlot,
      proposedSlotId: placed ? state!.slotId : undefined,
      referenceStart,
      proposedStart: placed ? state!.firstStart : undefined,
      referenceEnd,
      proposedEnd: placed ? state!.realEnd : undefined,
    }]
  }).sort((a, b) => a.operationId.localeCompare(b.operationId))
  const observedStability = Array.isArray(raw.value.stability)
    ? [...raw.value.stability].sort((a, b) => String((a as Record<string, unknown>).operationId).localeCompare(String((b as Record<string, unknown>).operationId)))
    : raw.value.stability
  if (canonicalize(stability) !== canonicalize(observedStability)) {
    add('STABILITY_MISMATCH', 'result', input.inputId, 'pénalités de stabilité incohérentes avec les références actives', {
      expected: stability,
      observed: observedStability,
    })
  }
  let incompleteOrders = 0
  let weightedTardinessSeconds = 0
  let maxTardinessSeconds = 0
  let lateUrgentOrders = 0
  const tardinessByOrder = new Map<string, number>()
  for (const orderId of selectedOrderIds) {
    const complete = completeByOrder.get(orderId) === true
    if (!complete) incompleteOrders += 1
    const end = complete ? endByOrder.get(orderId) ?? input.horizonSeconds : input.horizonSeconds
    const due = relative(input.workOrders.find(order => order.id === orderId)!.dueDate, context.referenceMs)
    const tardiness = due === undefined ? 0 : Math.max(0, end - due)
    const priority = priorityByOrder.get(orderId)!
    tardinessByOrder.set(orderId, tardiness)
    weightedTardinessSeconds += priority.weight * tardiness
    maxTardinessSeconds = Math.max(maxTardinessSeconds, tardiness)
    if (tardiness > 0 && priority.urgency.active) lateUrgentOrders += 1
  }
  const placedStates = [...raw.states.values()].filter(state => state.placed && context.expectedIds.has(state.operationId))
  const setupSeconds = placedStates.reduce((sum, state) => sum + state.setupSeconds, 0)
  const makespan = placedStates.reduce((maximum, state) => Math.max(maximum, state.realEnd ?? 0), 0)
  const expectedIndicators = {
    incompleteOrders,
    weightedTardinessSeconds,
    maxTardinessSeconds,
    lateUrgentOrders,
    limitedMoves: stability.filter(item => item.changed && item.zone === 'limitee').length,
    absoluteShiftSeconds: stability.filter(item => item.changed).reduce((sum, item) => sum + item.shiftSeconds, 0),
    setupSeconds,
    makespan,
    placedOperations: placedStates.length,
    unplacedOperations: context.expectedIds.size - placedStates.length,
  }
  const observedIndicators = raw.value.indicators && typeof raw.value.indicators === 'object' && !Array.isArray(raw.value.indicators)
    ? raw.value.indicators as Record<string, unknown>
    : {}
  for (const [key, expected] of Object.entries(expectedIndicators)) {
    if (observedIndicators[key] !== expected) {
      add('INDICATOR_MISMATCH', 'indicator', key, `indicateur ${key} recalculé différemment`, { expected, observed: observedIndicators[key] })
    }
  }
  const referenceObjective: Record<string, number> = {}
  for (const level of input.parameters.objective.levels) {
    if (level.name === 'incompleteOrders') {
      const totals = new Map<string, number>()
      for (const orderId of selectedOrderIds) {
        const priority = priorityByOrder.get(orderId)!
        if (!totals.has(priority.priorityClass)) totals.set(priority.priorityClass, 0)
        if (!referenceCompleteByOrder.get(orderId)) totals.set(priority.priorityClass, totals.get(priority.priorityClass)! + 1)
      }
      for (const [code, value] of totals) referenceObjective[`incompleteOrders:${code}`] = level.weight * value
      continue
    }
    let value = 0
    if (level.name === 'weightedTardiness') {
      for (const orderId of selectedOrderIds) {
        const priority = priorityByOrder.get(orderId)!
        const due = relative(input.workOrders.find(order => order.id === orderId)!.dueDate, context.referenceMs)
        if (due === undefined) continue
        const end = referenceCompleteByOrder.get(orderId) ? referenceEndByOrder.get(orderId) ?? input.horizonSeconds : input.horizonSeconds
        value += priority.weight * Math.max(0, end - due)
      }
    } else if (level.name === 'limitedMoves') {
      for (const operation of context.operations.values()) {
        if (!operation.selected || operation.fixed || operation.reference.length === 0) continue
        const before = operation.reference
        const after = referenceByOperation.get(operation.source.id) ?? []
        const zone = zoneDeplacement(before, after, operation.zones)
        if (zone !== 'limitee') continue
        const referenceStart = Math.min(...before.map(segment => segment.start))
        const proposedStart = after.length > 0 ? Math.min(...after.map(segment => segment.start)) : undefined
        const changed = after.length === 0 || proposedStart !== referenceStart || Math.max(...after.map(segment => segment.end)) !== Math.max(...before.map(segment => segment.end)) || after[0]!.slotId !== before[0]!.slotId
        if (!changed) continue
        const slotChanged = after.length === 0 || after[0]!.slotId !== before[0]!.slotId
        const shift = proposedStart === undefined ? Math.max(1, Math.abs(input.horizonSeconds - referenceStart), Math.abs(referenceStart)) : Math.abs(proposedStart - referenceStart)
        value += 1 + (slotChanged ? 10 : 0) + shift
      }
    } else if (level.name === 'setupCost') {
      value = reference.segments.reduce((sum, segment) => sum + (segment.phases?.setup ?? 0), 0)
    } else if (level.name === 'makespan') {
      value = reference.segments.reduce((maximum, segment) => Math.max(maximum, segment.end), 0)
    }
    referenceObjective[level.name] = level.weight * value
  }
  const objective = Array.isArray(raw.value.objective)
    ? raw.value.objective.flatMap(entry => entry && typeof entry === 'object' && !Array.isArray(entry) ? [entry as Record<string, unknown>] : [])
    : []
  const optimized = [...selectedOrderIds].sort((a, b) => {
    const incompleteA = !completeByOrder.get(a)
    const incompleteB = !completeByOrder.get(b)
    if (incompleteA !== incompleteB) return incompleteA ? 1 : -1
    return (firstByOrder.get(a) ?? input.horizonSeconds) - (firstByOrder.get(b) ?? input.horizonSeconds) || a.localeCompare(b)
  })
  const observedOrders = new Map((Array.isArray(raw.value.orderExplanations) ? raw.value.orderExplanations : []).flatMap(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const order = entry as Record<string, unknown>
    return [[String(order.id), order] as const]
  }))
  for (const orderId of selectedOrderIds) {
    const priority = priorityByOrder.get(orderId)!
    const section = sectionByOrder.get(orderId)!
    const complete = completeByOrder.get(orderId) === true
    const realEnd = complete ? endByOrder.get(orderId) : undefined
    const firstStart = firstByOrder.get(orderId)
    const referenceEnd = referenceEndByOrder.get(orderId)
    const referenceStart = referenceStartByOrder.get(orderId)
    const expectedBase = {
      id: orderId,
      profileId: section.profileId,
      profileVersion: section.profileVersion,
      score: priority.score,
      weight: priority.weight,
      startingRank: priority.startingRank,
      priorityClass: priority.priorityClass,
      priorityClassRank: priority.priorityClassRank,
      criteria: priority.criteria,
      urgency: priority.urgency,
      referenceStart,
      referenceEnd,
    }
    const observed = observedOrders.get(orderId)
    if (!observed) {
      add('RESULT_TRUNCATED', 'order', orderId, 'explication d’OF absente', { orderId, expected: expectedBase, observed: null })
      continue
    }
    for (const [key, expected] of Object.entries(expectedBase)) {
      if (canonicalize(observed[key]) !== canonicalize(expected)) {
        add('PROFILE_MISMATCH', 'order', orderId, `explication de profil altérée pour ${key}`, { orderId, expected, observed: observed[key] })
      }
    }
    const referenceGapSeconds = realEnd !== undefined && referenceEnd !== undefined ? realEnd - referenceEnd : undefined
    const expectedResult = {
      optimizedRank: optimized.indexOf(orderId) + 1,
      placed: complete,
      firstStart,
      realEnd,
      referenceGapSeconds,
      tardinessSeconds: tardinessByOrder.get(orderId) ?? 0,
    }
    for (const [key, expected] of Object.entries(expectedResult)) {
      if (canonicalize(observed[key]) !== canonicalize(expected)) {
        add('INDICATOR_MISMATCH', 'order', orderId, `résultat explicable altéré pour ${key}`, { orderId, expected, observed: observed[key] })
      }
    }
    const operations = [...context.operations.values()]
      .filter(operation => operation.selected && operation.order.id === orderId)
      .sort((a, b) => a.source.id.localeCompare(b.source.id))
    const reasons = operations.flatMap(operation => raw.unplaced.get(operation.source.id) ?? [])
    const expectedConstraint = reasons.length > 0
      ? { activeConstraint: reasons[0], causeType: 'verified' }
      : referenceGapSeconds !== undefined && referenceGapSeconds !== 0
        ? {
            activeConstraint: {
              code: 'OBJECTIVE_TRADEOFF',
              detail: `écart de ${referenceGapSeconds} s à la référence après arbitrage lexicographique`,
              params: { orderId, levelReached: raw.status },
            },
            causeType: raw.status === 'OPTIMAL' ? 'verified' : 'hypothesis',
          }
        : { activeConstraint: undefined, causeType: undefined }
    for (const [key, expected] of Object.entries(expectedConstraint)) {
      if (canonicalize(observed[key]) !== canonicalize(expected)) {
        add('INDICATOR_MISMATCH', 'order', orderId, `contrainte explicable altérée pour ${key}`, { orderId, expected, observed: observed[key] })
      }
    }
  }
  for (const orderId of observedOrders.keys()) {
    if (!selectedOrderIds.includes(orderId)) {
      add('UNESTIMATED_OPERATION', 'order', orderId, 'explication pour un OF hors périmètre', { orderId })
    }
  }
  for (const [index, entry] of objective.entries()) {
    const levelNumber = typeof entry.level === 'number' ? entry.level : index + 1
    const level = input.parameters.objective.levels[levelNumber - 1]
    if (!level || entry.name !== level.name || entry.weight !== level.weight) {
      add('OBJECTIVE_MISMATCH', 'objective', String(entry.name ?? index), 'niveau ou poids différent du profil original', {
        expected: level,
        observed: { name: entry.name, weight: entry.weight, level: entry.level },
      })
      continue
    }
    if (entry.status === 'UNKNOWN' || entry.status === 'INFEASIBLE') {
      if (entry.value !== null) {
        add('OBJECTIVE_MISMATCH', 'objective', level.name, 'valeur inventée pour une passe sans solution prouvée', {
          expected: null,
          observed: entry.value,
        })
      }
      continue
    }
    let expected = 0
    if (level.name === 'incompleteOrders') {
      const classCode = String(entry.class ?? 'standard')
      expected = level.weight * selectedOrderIds.filter(orderId =>
        priorityByOrder.get(orderId)!.priorityClass === classCode && !completeByOrder.get(orderId),
      ).length
    } else if (level.name === 'weightedTardiness') expected = level.weight * weightedTardinessSeconds
    else if (level.name === 'limitedMoves') expected = level.weight * stability.reduce((sum, item) => sum + item.totalPenalty, 0)
    else if (level.name === 'setupCost') expected = level.weight * setupSeconds
    else if (level.name === 'makespan') expected = level.weight * makespan
    const referenceKey = level.name === 'incompleteOrders' ? `${level.name}:${String(entry.class ?? 'standard')}` : level.name
    const referenceValue = referenceObjective[referenceKey]
    if (entry.value !== expected || (referenceValue !== undefined && entry.referenceValue !== referenceValue)) {
      add('OBJECTIVE_MISMATCH', 'objective', `${level.name}:${String(entry.class ?? '')}`, 'valeur ou référence lexicographique incohérente', {
        expected: { value: expected, referenceValue },
        observed: { value: entry.value, referenceValue: entry.referenceValue },
      })
    }
    if (entry.status === 'OPTIMAL' && (entry.bound !== expected || entry.optimalityGap !== 0)) {
      add('OPTIMALITY_PROOF_MISMATCH', 'objective', level.name, 'borne ou écart incompatible avec la valeur déclarée', {
        expected: { bound: expected, optimalityGap: 0 },
        observed: { bound: entry.bound, optimalityGap: entry.optimalityGap },
      })
    }
  }
  if (raw.status === 'OPTIMAL' && (
    objective.length === 0 ||
    raw.value.levelReached !== objective.length ||
    objective.some(entry => entry.status !== 'OPTIMAL' || entry.value === null)
  )) {
    add('OPTIMALITY_PROOF_MISMATCH', 'result', input.inputId, 'optimalité globale annoncée sur des passes incomplètes', {
      expected: 'toutes les passes OPTIMAL et levelReached correspondant',
      observed: { levelReached: raw.value.levelReached, passes: objective.length },
    })
  }
  if (typeof raw.value.levelReached === 'number' && raw.value.levelReached > objective.length) {
    add('OBJECTIVE_MISMATCH', 'result', input.inputId, 'niveau atteint supérieur au nombre de passes', {
      expected: objective.length,
      observed: raw.value.levelReached,
    })
  }
  return { complete: incompleteOrders === 0 }
}
