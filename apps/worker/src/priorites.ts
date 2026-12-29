import type { SimulationInput } from '@mespa/contracts'
import {
  construireReference,
  evaluerPrioritesOrders,
  zoneDeplacement,
  zoneTouchee,
  type ChargeOperationResult,
  type OrderPriorityData,
  type OrderPriorityExplanation,
  type PlanOperation,
  type PlanSegment,
} from '@mespa/domain'
import { contexteDomainDepuisPhotographie } from '@mespa/persistence'
import type { OrderIndustriel } from '@mespa/solver-adapter'

export interface ProjectionPriorites {
  orders: OrderIndustriel[]
  referenceObjective: Record<string, number>
  parOrder: Map<string, OrderPriorityExplanation>
  referenceSegments: PlanSegment[]
}

function relative(iso: string | undefined, referenceMs: number): number | undefined {
  return iso === undefined ? undefined : (Date.parse(iso) - referenceMs) / 1000
}

function uniqueOperations(operations: PlanOperation[]): PlanOperation[] {
  return [...new Map(operations.map(operation => [operation.id, operation])).values()]
}

function chargeReservation(
  operation: PlanOperation,
  references: PlanSegment[],
): Pick<PlanOperation, 'durationSeconds' | 'setupSeconds' | 'baseSetupSeconds' | 'phaseDurations'> {
  const phaseDurations = references.every(segment => segment.phases)
    ? references.reduce<NonNullable<PlanOperation['phaseDurations']>>((total, segment) => ({
        setup: total.setup + segment.phases!.setup,
        startup: total.startup + segment.phases!.startup,
        run: total.run + segment.phases!.run,
        unallocated: total.unallocated + segment.phases!.unallocated,
      }), { setup: 0, startup: 0, run: 0, unallocated: 0 })
    : undefined
  return {
    durationSeconds: references.reduce((total, segment) => total + segment.end - segment.start, 0),
    setupSeconds: references.reduce((total, segment) => total + (segment.phases?.setup ?? operation.setupSeconds), 0),
    baseSetupSeconds: operation.baseSetupSeconds ?? operation.setupSeconds,
    phaseDurations,
  }
}

export function projeterPriorites(
  entree: SimulationInput,
  charges: Map<string, ChargeOperationResult>,
): ProjectionPriorites {
  const referenceMs = Date.parse(entree.referenceDate)
  const horizon = entree.horizonSeconds
  const selectedOrderIds = new Set(entree.workOrders.filter(order => order.selected !== false).map(order => order.id))
  const executableIds = new Set(entree.operations.filter(operation =>
    selectedOrderIds.has(operation.orderId) && !operation.completedAt && (charges.get(operation.id)?.remainingSeconds ?? 0) > 0,
  ).map(operation => operation.id))
  const photograph = contexteDomainDepuisPhotographie(entree)
  const activeByOperation = new Map<string, PlanSegment[]>()
  for (const segment of photograph.segmentsActifs) {
    const segments = activeByOperation.get(segment.operationId) ?? []
    segments.push(segment)
    activeByOperation.set(segment.operationId, segments)
  }
  const operations = photograph.contexte.operations.map(operation => {
    const charge = charges.get(operation.id)
    if (!charge) return operation
    return {
      ...operation,
      durationSeconds: charge.remainingSeconds,
      phaseDurations: charge.origin === 'charge-calculee'
        ? { setup: charge.setupSeconds, startup: charge.startupSeconds, run: charge.runSeconds, unallocated: 0 }
        : { setup: 0, startup: 0, run: 0, unallocated: charge.remainingSeconds },
      referenceSegments: activeByOperation.get(operation.id) ?? [],
    }
  })
  const operationMap = new Map(operations.map(operation => [operation.id, operation]))
  const hardOperations = operations.filter(operation => {
    const references = activeByOperation.get(operation.id) ?? []
    const selected = executableIds.has(operation.id)
    return references.length > 0 && (!selected || operation.started || operation.locked || photograph.externalOperationIds.has(operation.id) || references.some(segment => zoneTouchee(segment.start, segment.end, photograph.contexte.zones) === 'gelee'))
  }).map(operation => {
    const references = activeByOperation.get(operation.id) ?? []
    const reservation = !executableIds.has(operation.id) || photograph.externalOperationIds.has(operation.id)
    return {
      ...operation,
      ...(reservation ? chargeReservation(operation, references) : {}),
      started: true,
      referenceSegments: references,
    }
  })
  const hardIds = new Set(hardOperations.map(operation => operation.id))
  const executableOperations = operations.filter(operation => executableIds.has(operation.id) && !hardIds.has(operation.id))
  const baseOperations = uniqueOperations([...hardOperations, ...executableOperations])
  const base = (operationsBase: PlanOperation[]) => ({
    horizonSeconds: horizon,
    operations: uniqueOperations(operationsBase),
    slots: photograph.contexte.slots,
    setupRules: photograph.contexte.setupRules,
    workforcePools: photograph.contexte.workforcePools,
    zones: photograph.contexte.zones,
    nowSeconds: 0,
  })
  const orders = entree.workOrders.filter(order =>
    selectedOrderIds.has(order.id) && entree.operations.some(operation => operation.orderId === order.id && executableIds.has(operation.id)),
  )
  const earliestFinishes = new Map<string, number>()
  for (const order of orders) {
    const own = executableOperations.filter(operation => operation.orderId === order.id)
    const ownIds = new Set([...own, ...hardOperations.filter(operation => operation.orderId === order.id)].map(operation => operation.id))
    const result = construireReference(base([...hardOperations, ...own]))
    const ownSegments = result.segments.filter(segment => ownIds.has(segment.operationId))
    const complete = [...ownIds].every(operationId => ownSegments.some(segment => segment.operationId === operationId))
    if (complete && ownSegments.length > 0) earliestFinishes.set(order.id, Math.max(...ownSegments.map(segment => segment.end)))
  }

  const priorityData = new Map<string, OrderPriorityData>()
  for (const order of orders) {
    const own = operations.filter(operation => operation.orderId === order.id && executableIds.has(operation.id))
    const hypothesis = [...entree.parameters.hypotheses].reverse().find(candidate => candidate.kind === 'urgency' && candidate.workOrderId === order.id)
    const baseUrgency = order.urgency
    priorityData.set(order.id, {
      id: order.id,
      started: own.some(operation => operation.started),
      locked: entree.locks.some(lock => own.some(operation => operation.id === lock.operationId)),
      dueSeconds: relative(order.dueDate, referenceMs),
      createdSeconds: relative(order.createdAt, referenceMs)!,
      referenceSeconds: 0,
      horizonSeconds: horizon,
      earliestFinishSeconds: earliestFinishes.get(order.id),
      urgency: {
        declared: hypothesis !== undefined || baseUrgency?.declared === true,
        validUntilSeconds: hypothesis
          ? relative(hypothesis.validUntil, referenceMs)
          : relative(baseUrgency?.validUntil, referenceMs),
        weight: hypothesis?.weight ?? baseUrgency?.weight,
      },
    })
  }

  const explanations: OrderPriorityExplanation[] = []
  for (const section of entree.sections) {
    const data = orders.filter(order => order.sectionId === section.id).map(order => priorityData.get(order.id)!)
    explanations.push(...evaluerPrioritesOrders(data, section.priorities))
  }
  const parOrder = new Map(explanations.map(explanation => [explanation.orderId, explanation]))
  const sectionByOrder = new Map(orders.map(order => [order.id, order.sectionId]))
  const compareOrders = (a: PlanOperation, b: PlanOperation): number => {
    const rankA = parOrder.get(a.orderId)?.startingRank ?? Number.MAX_SAFE_INTEGER
    const rankB = parOrder.get(b.orderId)?.startingRank ?? Number.MAX_SAFE_INTEGER
    return rankA - rankB || (sectionByOrder.get(a.orderId) ?? '').localeCompare(sectionByOrder.get(b.orderId) ?? '') || a.orderId.localeCompare(b.orderId) || a.id.localeCompare(b.id)
  }
  const reference = construireReference(base(baseOperations), {
    ordre: [],
    finAuPlusTot: () => Number.POSITIVE_INFINITY,
    comparer: compareOrders,
  })
  const referenceSegmentsByOrder = new Map<string, PlanSegment[]>()
  for (const segment of reference.segments) {
    const operation = operationMap.get(segment.operationId)
    if (!operation) continue
    const segments = referenceSegmentsByOrder.get(operation.orderId) ?? []
    segments.push(segment)
    referenceSegmentsByOrder.set(operation.orderId, segments)
  }
  const referenceComplete = new Map<string, boolean>()
  for (const order of orders) {
    const ownIds = baseOperations.filter(operation => operation.orderId === order.id).map(operation => operation.id)
    const segments = referenceSegmentsByOrder.get(order.id) ?? []
    referenceComplete.set(order.id, ownIds.length > 0 && ownIds.every(operationId => segments.some(segment => segment.operationId === operationId)))
  }

  const projectedOrders = explanations.map(explanation => {
    const segments = referenceSegmentsByOrder.get(explanation.orderId) ?? []
    const section = entree.sections.find(candidate => candidate.id === sectionByOrder.get(explanation.orderId))!
    return {
      id: explanation.orderId,
      profileId: section.profileId,
      profileVersion: section.profileVersion,
      score: explanation.score,
      weight: explanation.weight,
      startingRank: explanation.startingRank,
      priorityClass: explanation.priorityClass,
      priorityClassRank: explanation.priorityClassRank,
      criteria: explanation.criteria.map(criterion => ({ ...criterion })),
      urgency: explanation.urgency,
      referenceStart: segments.length > 0 ? Math.min(...segments.map(segment => segment.start)) : undefined,
      referenceEnd: referenceComplete.get(explanation.orderId) && segments.length > 0 ? Math.max(...segments.map(segment => segment.end)) : undefined,
    }
  }).sort((a, b) => a.startingRank - b.startingRank || a.id.localeCompare(b.id))

  const referenceObjective: Record<string, number> = {}
  for (const level of entree.parameters.objective.levels) {
    if (level.name === 'incompleteOrders') {
      const totals = new Map<string, number>()
      for (const order of projectedOrders) {
        if (!totals.has(order.priorityClass)) totals.set(order.priorityClass, 0)
        if (!referenceComplete.get(order.id)) totals.set(order.priorityClass, (totals.get(order.priorityClass) ?? 0) + 1)
      }
      for (const [code, value] of totals) referenceObjective[`incompleteOrders:${code}`] = level.weight * value
      continue
    }
    let value = 0
    if (level.name === 'weightedTardiness') {
      for (const order of projectedOrders) {
        const due = relative(orders.find(candidate => candidate.id === order.id)?.dueDate, referenceMs)
        if (due === undefined) continue
        const end = referenceComplete.get(order.id) ? order.referenceEnd! : horizon
        value += order.weight * Math.max(0, end - due)
      }
    } else if (level.name === 'limitedMoves') {
      for (const operation of executableOperations) {
        const before = activeByOperation.get(operation.id) ?? []
        if (before.length === 0) continue
        const after = reference.segments.filter(segment => segment.operationId === operation.id)
        const section = entree.sections.find(candidate => candidate.id === sectionByOrder.get(operation.orderId))!
        const zone = zoneDeplacement(before, after, section.zones!)
        if (zone !== 'limitee') continue
        const referenceStart = Math.min(...before.map(segment => segment.start))
        const proposedStart = after.length > 0 ? Math.min(...after.map(segment => segment.start)) : undefined
        const changed = after.length === 0 || proposedStart !== referenceStart || Math.max(...after.map(segment => segment.end)) !== Math.max(...before.map(segment => segment.end)) || after[0]!.slotId !== before[0]!.slotId
        if (!changed) continue
        const slotChanged = after.length === 0 || after[0]!.slotId !== before[0]!.slotId
        const shift = proposedStart === undefined ? Math.max(1, Math.abs(horizon - referenceStart), Math.abs(referenceStart)) : Math.abs(proposedStart - referenceStart)
        value += 1 + (slotChanged ? 10 : 0) + shift
      }
    } else if (level.name === 'setupCost') {
      value = reference.segments.reduce((sum, segment) => sum + (segment.phases?.setup ?? 0), 0)
    } else if (level.name === 'makespan') {
      value = reference.segments.reduce((maximum, segment) => Math.max(maximum, segment.end), 0)
    }
    referenceObjective[level.name] = level.weight * value
  }

  return { orders: projectedOrders, referenceObjective, parOrder, referenceSegments: reference.segments }
}
