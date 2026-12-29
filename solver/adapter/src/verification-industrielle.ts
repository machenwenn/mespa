import { analyserEffectifsPlan, verifierPlan, zoneDeplacement, zoneTouchee, type PlanInput, type PlanOperation, type PlanSegment, type ZonesStabilite } from '@mespa/domain'

import {
  FORMAT_INDUSTRIEL,
  type CasIndustriel,
  type OperationIndustrielle,
  type PhaseSeconds,
  type ResultatIndustriel,
  type SegmentIndustriel,
} from './cas.js'

function integer(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error(`${label} entier requis`)
  return value
}

function phaseSeconds(value: unknown, label: string): PhaseSeconds {
  if (!value || typeof value !== 'object') throw new Error(`${label} invalides`)
  const candidate = value as Record<string, unknown>
  const result = {
    setup: integer(candidate.setup, `${label}.setup`),
    startup: integer(candidate.startup, `${label}.startup`),
    run: integer(candidate.run, `${label}.run`),
    unallocated: integer(candidate.unallocated, `${label}.unallocated`),
  }
  if (Object.values(result).some(duration => duration < 0)) throw new Error(`${label} négatives`)
  return result
}

function decodeSegment(value: unknown, label: string): SegmentIndustriel {
  if (!value || typeof value !== 'object') throw new Error(`${label} invalide`)
  const segment = value as Record<string, unknown>
  for (const key of ['operationId', 'orderId', 'slotId', 'resourceId']) {
    if (typeof segment[key] !== 'string' || !segment[key]) throw new Error(`${label}.${key} requis`)
  }
  if (typeof segment.fixed !== 'boolean') throw new Error(`${label}.fixed invalide`)
  const start = integer(segment.start, `${label}.start`)
  const end = integer(segment.end, `${label}.end`)
  if (end <= start) throw new Error(`${label} de durée nulle`)
  return {
    index: integer(segment.index, `${label}.index`),
    operationId: segment.operationId as string,
    orderId: segment.orderId as string,
    slotId: segment.slotId as string,
    resourceId: segment.resourceId as string,
    start,
    end,
    phases: segment.phases === null ? null : phaseSeconds(segment.phases, `${label}.phases`),
    fixed: segment.fixed,
  }
}

function decoderWorkforce(value: unknown): ResultatIndustriel['workforce'] {
  if (!Array.isArray(value)) throw new Error('projections du personnel absentes')
  return value.map((group, groupIndex) => {
    if (!group || typeof group !== 'object') throw new Error(`workforce[${groupIndex}] invalide`)
    const candidate = group as Record<string, unknown>
    if (typeof candidate.poolId !== 'string' || !candidate.poolId || !Array.isArray(candidate.intervals)) {
      throw new Error(`workforce[${groupIndex}] incomplet`)
    }
    const peak = integer(candidate.peak, `workforce[${groupIndex}].peak`)
    if (peak < 0) throw new Error(`workforce[${groupIndex}].peak négatif`)
    const intervals = candidate.intervals.map((value, index) => {
      if (!value || typeof value !== 'object') throw new Error(`workforce[${groupIndex}].intervals[${index}] invalide`)
      const interval = value as Record<string, unknown>
      const start = integer(interval.start, 'workforce.start')
      const end = integer(interval.end, 'workforce.end')
      const demand = integer(interval.demand, 'workforce.demand')
      const committed = integer(interval.committed, 'workforce.committed')
      if (end <= start || demand < 0 || committed < 0 || committed > demand || typeof interval.binding !== 'boolean') {
        throw new Error(`intervalle du personnel invalide pour ${candidate.poolId}`)
      }
      const available = interval.available === null ? null : integer(interval.available, 'workforce.available')
      const deficit = interval.deficit === null ? null : integer(interval.deficit, 'workforce.deficit')
      if ((available !== null && available < 0) || (deficit !== null && deficit < 0) || (available === null) !== (deficit === null)) {
        throw new Error(`capacité du personnel invalide pour ${candidate.poolId}`)
      }
      return { start, end, demand, committed, available, deficit, binding: interval.binding }
    })
    return { poolId: candidate.poolId, peak, intervals }
  })
}

function decoderObjective(value: unknown): ResultatIndustriel['objective'] {
  if (!Array.isArray(value)) throw new Error('preuves lexicographiques absentes')
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error(`objective[${index}] invalide`)
    const candidate = entry as Record<string, unknown>
    if (typeof candidate.name !== 'string' || !candidate.name || !['OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN'].includes(String(candidate.status))) {
      throw new Error(`objective[${index}] incomplet`)
    }
    const weight = integer(candidate.weight, `objective[${index}].weight`)
    if (weight <= 0 || weight > 1000) throw new Error(`poids d'objectif invalide à ${index}`)
    const normalized = candidate.value === null ? null : integer(candidate.value, `objective[${index}].value`)
    return {
      ...candidate,
      name: candidate.name,
      weight,
      value: normalized,
      status: candidate.status,
      bound: candidate.bound === undefined ? undefined : Number(candidate.bound),
      optimalityGap: candidate.optimalityGap === undefined ? undefined : Number(candidate.optimalityGap),
      referenceValue: candidate.referenceValue === undefined ? undefined : Number(candidate.referenceValue),
    } as ResultatIndustriel['objective'][number]
  })
}

function decoderStability(value: unknown): ResultatIndustriel['stability'] {
  if (!Array.isArray(value)) throw new Error('explications de stabilité absentes')
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error(`stability[${index}] invalide`)
    const candidate = entry as Record<string, unknown>
    if (typeof candidate.operationId !== 'string' || typeof candidate.orderId !== 'string' || !['gelee', 'limitee', 'libre'].includes(String(candidate.zone))) {
      throw new Error(`stability[${index}] incomplet`)
    }
    for (const key of ['changed', 'slotChanged']) {
      if (typeof candidate[key] !== 'boolean') throw new Error(`stability[${index}].${key} invalide`)
    }
    const result = { ...candidate } as unknown as ResultatIndustriel['stability'][number]
    for (const key of ['shiftSeconds', 'operationPenalty', 'slotPenalty', 'shiftPenalty', 'totalPenalty'] as const) {
      const number = integer(candidate[key], `stability[${index}].${key}`)
      if (number < 0) throw new Error(`stability[${index}].${key} négative`)
      result[key] = number
    }
    return result
  })
}

function decoderOrderExplanations(value: unknown): ResultatIndustriel['orderExplanations'] {
  if (!Array.isArray(value)) throw new Error('explications par OF absentes')
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error(`orderExplanations[${index}] invalide`)
    const candidate = entry as Record<string, unknown>
    if (typeof candidate.id !== 'string' || !candidate.id || !Array.isArray(candidate.criteria) || !candidate.urgency || typeof candidate.urgency !== 'object') {
      throw new Error(`orderExplanations[${index}] incomplet`)
    }
    integer(candidate.score, `orderExplanations[${index}].score`)
    integer(candidate.weight, `orderExplanations[${index}].weight`)
    integer(candidate.startingRank, `orderExplanations[${index}].startingRank`)
    return candidate as unknown as ResultatIndustriel['orderExplanations'][number]
  })
}

export function decoderResultatIndustriel(value: unknown): ResultatIndustriel {
  if (!value || typeof value !== 'object') throw new Error('résultat industriel invalide')
  const result = value as Record<string, unknown>
  if (result.format !== FORMAT_INDUSTRIEL) throw new Error('format de résultat industriel inattendu')
  if (typeof result.caseId !== 'string' || !result.caseId) throw new Error('caseId de résultat requis')
  if (!['OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN'].includes(String(result.status))) throw new Error('statut solveur invalide')
  if (!['COMPLETE', 'PARTIAL', 'INFEASIBLE', 'UNKNOWN'].includes(String(result.solutionKind))) throw new Error('solutionKind invalide')
  if (typeof result.complete !== 'boolean' || typeof result.engageable !== 'boolean' || typeof result.verified !== 'boolean') {
    throw new Error('indicateurs de résultat booléens requis')
  }
  if (!['supported-constraints', 'original-snapshot'].includes(String(result.verificationScope))) throw new Error('portée de vérification invalide')
  if (!Array.isArray(result.segments) || !Array.isArray(result.reservations) || !Array.isArray(result.operationStates) || !Array.isArray(result.unplaced)) {
    throw new Error('segments, réservations, états et motifs requis')
  }
  const segments = result.segments.map((segment, index) => decodeSegment(segment, `segments[${index}]`))
  const reservations = result.reservations.map((segment, index) => decodeSegment(segment, `reservations[${index}]`))
  const operationStates = result.operationStates.map((value, index) => {
    if (!value || typeof value !== 'object') throw new Error(`operationStates[${index}] invalide`)
    const state = value as Record<string, unknown>
    if (typeof state.operationId !== 'string' || typeof state.orderId !== 'string' || typeof state.placed !== 'boolean') {
      throw new Error(`operationStates[${index}] incomplet`)
    }
    const setupSeconds = integer(state.setupSeconds, `operationStates[${index}].setupSeconds`)
    const durationSeconds = integer(state.durationSeconds, `operationStates[${index}].durationSeconds`)
    if (setupSeconds < 0 || durationSeconds <= 0) throw new Error(`operationStates[${index}] durées invalides`)
    return {
      operationId: state.operationId,
      orderId: state.orderId,
      placed: state.placed,
      slotId: state.slotId === undefined ? undefined : String(state.slotId),
      firstStart: state.firstStart === undefined ? undefined : integer(state.firstStart, 'firstStart'),
      realEnd: state.realEnd === undefined ? undefined : integer(state.realEnd, 'realEnd'),
      setupSeconds,
      durationSeconds,
      phases: phaseSeconds(state.phases, `operationStates[${index}].phases`),
    }
  })
  const unplaced = result.unplaced.map((value, index) => {
    if (!value || typeof value !== 'object') throw new Error(`unplaced[${index}] invalide`)
    const entry = value as Record<string, unknown>
    if (typeof entry.operationId !== 'string' || !Array.isArray(entry.reasons) || entry.reasons.length === 0) {
      throw new Error(`unplaced[${index}] sans motif`)
    }
    return {
      operationId: entry.operationId,
      reasons: entry.reasons.map(reason => {
        if (!reason || typeof reason !== 'object' || typeof reason.code !== 'string' || typeof reason.detail !== 'string') {
          throw new Error(`motif invalide pour ${entry.operationId}`)
        }
        return reason as ResultatIndustriel['unplaced'][number]['reasons'][number]
      }),
    }
  })
  if (!result.indicators || typeof result.indicators !== 'object' || !result.timing || typeof result.timing !== 'object') {
    throw new Error('indicateurs ou timing absents')
  }
  const workforce = decoderWorkforce(result.workforce)
  const objective = decoderObjective(result.objective)
  const levelReached = integer(result.levelReached, 'levelReached')
  if (levelReached < 0) throw new Error('levelReached négatif')
  const orderExplanations = decoderOrderExplanations(result.orderExplanations)
  const stability = decoderStability(result.stability)
  const indicatorValues = result.indicators as Record<string, unknown>
  for (const key of ['incompleteOrders', 'weightedTardinessSeconds', 'maxTardinessSeconds', 'lateUrgentOrders', 'limitedMoves', 'absoluteShiftSeconds', 'setupSeconds', 'makespan', 'placedOperations', 'unplacedOperations']) {
    const indicator = integer(indicatorValues[key], `indicators.${key}`)
    if (indicator < 0) throw new Error(`indicators.${key} négatif`)
  }
  return { ...value, segments, reservations, operationStates, unplaced, workforce, objective, levelReached, orderExplanations, stability } as unknown as ResultatIndustriel
}

function totalPhases(phases: PhaseSeconds): number {
  return phases.setup + phases.startup + phases.run + phases.unallocated
}

function phaseKey(phases: PhaseSeconds | null | undefined): string {
  return phases ? [phases.setup, phases.startup, phases.run, phases.unallocated].join(',') : 'null'
}

function expectedSetup(cas: CasIndustriel, setupKey: string | undefined, base: number, previousKey: string | null | undefined): number | null {
  if (setupKey === undefined) return base
  if (previousKey !== null && previousKey !== undefined) {
    const rule = cas.setupRules.find(candidate => candidate.fromSetupKey === previousKey && candidate.toSetupKey === setupKey)
    if (rule) return rule.setupSeconds
    return previousKey === setupKey ? 0 : base
  }
  const possible = new Set([base, 0, ...cas.setupRules.filter(rule => rule.toSetupKey === setupKey).map(rule => rule.setupSeconds)])
  return possible.size === 1 ? [...possible][0]! : null
}

function zonesOperation(operation: OperationIndustrielle): ZonesStabilite {
  return operation.zones ?? { frozenUntilSeconds: 0, limitedUntilSeconds: 0 }
}

function segmentsFixes(operation: OperationIndustrielle) {
  if (operation.fixedSegments.length > 0) return operation.fixedSegments
  if (operation.fixedRequired && (operation.referenceSegments?.length ?? 0) > 0) return operation.referenceSegments!
  if ((operation.referenceSegments ?? []).some(segment => zoneTouchee(segment.start, segment.end, zonesOperation(operation)) === 'gelee')) {
    return operation.referenceSegments!
  }
  return []
}

function operationFixe(operation: OperationIndustrielle): boolean {
  return operation.fixedRequired || segmentsFixes(operation).length > 0
}

function customViolations(cas: CasIndustriel, result: ResultatIndustriel): string[] {
  const violations: string[] = []
  const operations = new Map(cas.operations.map(operation => [operation.id, operation]))
  const slots = new Map(cas.slots.map(slot => [slot.id, slot]))
  const states = new Map(result.operationStates.map(state => [state.operationId, state]))
  if (states.size !== cas.operations.length || result.operationStates.length !== cas.operations.length) {
    violations.push('états d’opérations absents ou dupliqués')
  }
  const segmentsByOperation = new Map<string, SegmentIndustriel[]>()
  for (const [collectionName, collection] of [['segments', result.segments], ['reservations', result.reservations]] as const) {
    collection.forEach((segment, index) => {
      if (segment.index !== index) violations.push(`index invalide dans ${collectionName} à ${index}`)
      const slot = slots.get(segment.slotId)
      if (!slot || slot.resourceId !== segment.resourceId) violations.push(`ressource invalide pour ${segment.operationId}`)
      if (segment.end > cas.horizon) violations.push(`segment hors horizon pour ${segment.operationId}`)
      if (collectionName === 'segments') {
        const operation = operations.get(segment.operationId)
        if (!operation) {
          violations.push(`opération inconnue ${segment.operationId}`)
          return
        }
        if (!operation.eligibleSlotIds.includes(segment.slotId) || operation.orderId !== segment.orderId) {
          violations.push(`affectation inéligible pour ${segment.operationId}`)
        }
        const list = segmentsByOperation.get(segment.operationId) ?? []
        list.push(segment)
        segmentsByOperation.set(segment.operationId, list)
        if (segment.phases && totalPhases(segment.phases) !== segment.end - segment.start) {
          violations.push(`phases incohérentes pour ${segment.operationId}`)
        }
      }
    })
  }
  for (const operation of cas.operations) {
    const state = states.get(operation.id)
    if (!state) continue
    const segments = segmentsByOperation.get(operation.id) ?? []
    if (!state.placed) {
      if (segments.length > 0) violations.push(`segments pour opération non placée ${operation.id}`)
      continue
    }
    const fixed = operationFixe(operation)
    const fixedSegments = segmentsFixes(operation)
    if (state.durationSeconds !== state.setupSeconds + operation.phases.startup + operation.phases.run + operation.phases.unallocated) {
      violations.push(`durée d’état incohérente pour ${operation.id}`)
    }
    if (state.phases.setup !== state.setupSeconds || state.phases.startup !== operation.phases.startup || state.phases.run !== operation.phases.run || state.phases.unallocated !== operation.phases.unallocated) {
      violations.push(`phases d’état incohérentes pour ${operation.id}`)
    }
    if (fixed) {
      const cleFixe = (segment: { slotId: string; start: number; end: number; phases: PhaseSeconds | null | undefined }) =>
        `${segment.slotId}:${segment.start}:${segment.end}:${phaseKey(segment.phases)}`
      const expected = fixedSegments.map(segment => cleFixe({ ...segment, phases: segment.phases ?? null })).sort()
      const observed = segments.map(segment => cleFixe(segment)).sort()
      if (JSON.stringify(expected) !== JSON.stringify(observed) || segments.some(segment => !segment.fixed)) {
        violations.push(`segments fixes modifiés pour ${operation.id}`)
      }
      if (segments.reduce((sum, segment) => sum + segment.end - segment.start, 0) < state.durationSeconds) {
        violations.push(`marge fixe insuffisante pour ${operation.id}`)
      }
    } else {
      const release = Math.max(operation.release, zonesOperation(operation).frozenUntilSeconds)
      if (state.firstStart === undefined || state.firstStart < release) violations.push(`FROZEN_WINDOW:borne avancée ou gel violé pour ${operation.id}`)
      if (segments.some(segment => segment.fixed || segment.phases === null)) violations.push(`segment fixe inattendu pour ${operation.id}`)
      if (segments.reduce((sum, segment) => sum + segment.end - segment.start, 0) !== state.durationSeconds) {
        violations.push(`somme des segments incohérente pour ${operation.id}`)
      }
      if (!operation.interruptible && segments.length !== 1) violations.push(`opération continue multisegment pour ${operation.id}`)
      const totals = {
        setup: segments.reduce((sum, segment) => sum + (segment.phases?.setup ?? 0), 0),
        startup: segments.reduce((sum, segment) => sum + (segment.phases?.startup ?? 0), 0),
        run: segments.reduce((sum, segment) => sum + (segment.phases?.run ?? 0), 0),
        unallocated: segments.reduce((sum, segment) => sum + (segment.phases?.unallocated ?? 0), 0),
      }
      if (totals.setup !== state.setupSeconds || totals.startup !== operation.phases.startup || totals.run !== operation.phases.run || totals.unallocated !== operation.phases.unallocated) {
        violations.push(`somme des phases incohérente pour ${operation.id}`)
      }
    }
    if (segments.length > 0) {
      const first = Math.min(...segments.map(segment => segment.start))
      const last = Math.max(...segments.map(segment => segment.end))
      if (state.firstStart !== first || state.realEnd !== last || segments.some(segment => segment.slotId !== state.slotId)) {
        violations.push(`bornes d’état incohérentes pour ${operation.id}`)
      }
    }
  }
  const cleReservation = (segment: { operationId: string; slotId: string; start: number; end: number; phases?: PhaseSeconds | null }) =>
    `${segment.operationId}:${segment.slotId}:${segment.start}:${segment.end}:${phaseKey(segment.phases)}`
  const expectedReservations = cas.reservations.map(segment => cleReservation(segment)).sort()
  const observedReservations = result.reservations.map(segment => cleReservation(segment)).sort()
  if (JSON.stringify(expectedReservations) !== JSON.stringify(observedReservations)) violations.push('réservations modifiées ou absentes')

  const envelopes: { slotId: string; start: number; end: number; id: string; setupKey?: string; operation?: OperationIndustrielle; reservation?: CasIndustriel['reservations'][number] }[] = []
  for (const operation of cas.operations) {
    const state = states.get(operation.id)
    if (state?.placed && state.slotId !== undefined && state.firstStart !== undefined && state.realEnd !== undefined) {
      envelopes.push({ slotId: state.slotId, start: state.firstStart, end: state.realEnd, id: operation.id, setupKey: operation.setupKey, operation })
    }
  }
  for (const reservation of cas.reservations) {
    envelopes.push({ slotId: reservation.slotId, start: reservation.start, end: reservation.end, id: reservation.operationId, setupKey: reservation.setupKey, reservation })
  }
  const bySlot = new Map<string, typeof envelopes>()
  for (const envelope of envelopes) {
    const list = bySlot.get(envelope.slotId) ?? []
    list.push(envelope)
    bySlot.set(envelope.slotId, list)
  }
  for (const [slotId, list] of bySlot) {
    const ordered = [...list].sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id))
    for (let index = 1; index < ordered.length; index += 1) {
      if (ordered[index]!.start < ordered[index - 1]!.end) violations.push(`chevauchement ou entrelacement sur ${slotId}`)
    }
    const slot = slots.get(slotId)!
    ordered.forEach((current, index) => {
      const previousKey = index > 0 ? ordered[index - 1]!.setupKey : slot.initialSetupKey
      const base = current.operation?.phases.setup ?? current.reservation?.baseSetupSeconds ?? current.reservation?.setupSeconds ?? 0
      const setupKey = current.operation?.setupKey ?? current.reservation?.setupKey
      const expected = expectedSetup(cas, setupKey, base, previousKey)
      const observed = current.operation ? states.get(current.operation.id)?.setupSeconds : current.reservation?.setupSeconds
      if (expected === null || observed !== expected) violations.push(`réglage de voisin incorrect pour ${current.id} sur ${slotId}`)
    })
  }

  for (const operation of cas.operations) {
    const state = states.get(operation.id)
    if (!state?.placed) continue
    for (const predecessor of operation.predecessors) {
      const predecessorState = states.get(predecessor.operationId)
      const end = predecessorState?.placed ? predecessorState.realEnd : predecessor.completedEndSeconds
      if (end === undefined) {
        violations.push(`prédécesseur non résolu pour ${operation.id}`)
        continue
      }
      if (state.firstStart === undefined || state.firstStart < end + predecessor.minDelaySeconds) violations.push(`délai minimal violé pour ${operation.id}`)
      if (predecessor.maxDelaySeconds !== undefined && (state.firstStart === undefined || state.firstStart > end + predecessor.maxDelaySeconds)) {
        violations.push(`délai maximal violé pour ${operation.id}`)
      }
    }
  }
  const expectedUnplaced = cas.operations.filter(operation => !states.get(operation.id)?.placed).map(operation => operation.id).sort()
  const observedUnplaced = result.unplaced.map(entry => entry.operationId).sort()
  if (JSON.stringify(expectedUnplaced) !== JSON.stringify(observedUnplaced)) violations.push('inventaire des opérations non placées incohérent')
  for (const operation of cas.operations) {
    if (!operation.invalidReason) continue
    const entry = result.unplaced.find(candidate => candidate.operationId === operation.id)
    if (states.get(operation.id)?.placed || !entry?.reasons.some(reason => reason.code === operation.invalidReason!.code)) {
      violations.push(`contradiction dure non diagnostiquée pour ${operation.id}`)
    }
  }
  const complete = expectedUnplaced.length === 0 && cas.unsupportedConstraints.length === 0 && ['OPTIMAL', 'FEASIBLE'].includes(result.status)
  if (result.complete !== complete) violations.push('indicateur de complétude incohérent')
  const engageable = complete && cas.engagementAllowed && ['OPTIMAL', 'FEASIBLE'].includes(result.status)
  if (result.engageable !== engageable) violations.push('indicateur d’engageabilité incohérent')
  return violations
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function expectedStability(cas: CasIndustriel, result: ResultatIndustriel): ResultatIndustriel['stability'] {
  const states = new Map(result.operationStates.map(state => [state.operationId, state]))
  return [...cas.operations].sort((a, b) => a.id.localeCompare(b.id)).flatMap(operation => {
    const references = operation.referenceSegments ?? []
    if (references.length === 0) return []
    const state = states.get(operation.id)
    if (!state) return []
    const referenceStart = Math.min(...references.map(segment => segment.start))
    const referenceEnd = Math.max(...references.map(segment => segment.end))
    const referenceSlot = [...references.map(segment => segment.slotId)].sort()[0]!
    const placed = state.placed && state.firstStart !== undefined && state.realEnd !== undefined
    const after = placed ? [{ start: state.firstStart!, end: state.realEnd! }] : []
    const zone = zoneDeplacement(references, after, zonesOperation(operation))
    const changed = !placed || state.slotId !== referenceSlot || state.firstStart !== referenceStart || state.realEnd !== referenceEnd
    const slotChanged = !placed || state.slotId !== referenceSlot
    const maximumShift = Math.max(1, Math.abs(cas.horizon - referenceStart), Math.abs(referenceStart), Math.abs(cas.horizon - referenceEnd), Math.abs(referenceEnd))
    const shift = placed ? Math.abs(state.firstStart! - referenceStart) : maximumShift
    const limited = zone === 'limitee'
    const operationPenalty = changed && limited ? 1 : 0
    const slotPenalty = slotChanged && limited ? 10 : 0
    const shiftPenalty = limited ? shift : 0
    return [{
      operationId: operation.id,
      orderId: operation.orderId,
      zone,
      changed,
      slotChanged,
      shiftSeconds: shift,
      operationPenalty,
      slotPenalty,
      shiftPenalty,
      totalPenalty: operationPenalty + slotPenalty + shiftPenalty,
      referenceSlotId: referenceSlot,
      referenceStart,
      referenceEnd,
      proposedSlotId: placed ? state.slotId : undefined,
      proposedStart: placed ? state.firstStart : undefined,
      proposedEnd: placed ? state.realEnd : undefined,
    }]
  })
}

function groupsByOrder(cas: CasIndustriel) {
  const groups = new Map<string, OperationIndustrielle[]>()
  for (const operation of cas.operations) {
    const operations = groups.get(operation.orderId) ?? []
    operations.push(operation)
    groups.set(operation.orderId, operations)
  }
  return groups
}

function objectiveViolations(cas: CasIndustriel, result: ResultatIndustriel, stability: ResultatIndustriel['stability']): string[] {
  const violations: string[] = []
  const states = new Map(result.operationStates.map(state => [state.operationId, state]))
  const groups = groupsByOrder(cas)
  let incompleteOrders = 0
  let weightedTardinessSeconds = 0
  let maxTardinessSeconds = 0
  let lateUrgentOrders = 0
  const tardinessByOrder = new Map<string, number>()
  const completeByOrder = new Map<string, boolean>()
  for (const [orderId, operations] of groups) {
    const first = operations[0]!
    if (operations.some(operation => operation.due !== first.due || operation.weight !== first.weight || operation.priorityClass !== first.priorityClass)) {
      violations.push(`critères incohérents entre opérations de ${orderId}`)
      continue
    }
    const complete = operations.every(operation => states.get(operation.id)?.placed === true)
    completeByOrder.set(orderId, complete)
    if (!complete) incompleteOrders += 1
    const end = complete
      ? Math.max(...operations.map(operation => states.get(operation.id)?.realEnd ?? 0))
      : cas.horizon
    const tardiness = first.due === null ? 0 : Math.max(0, end - first.due)
    tardinessByOrder.set(orderId, tardiness)
    weightedTardinessSeconds += first.weight * tardiness
    maxTardinessSeconds = Math.max(maxTardinessSeconds, tardiness)
    if (tardiness > 0 && cas.orders?.find(order => order.id === orderId)?.urgency.active) lateUrgentOrders += 1
  }
  const limitedMoves = stability.filter(item => item.changed && item.zone === 'limitee').length
  const absoluteShiftSeconds = stability.filter(item => item.changed).reduce((sum, item) => sum + item.shiftSeconds, 0)
  const placedOperations = result.operationStates.filter(state => state.placed).length
  const expectedIndicators = {
    incompleteOrders,
    weightedTardinessSeconds,
    maxTardinessSeconds,
    lateUrgentOrders,
    limitedMoves,
    absoluteShiftSeconds,
    setupSeconds: result.operationStates.filter(state => state.placed).reduce((sum, state) => sum + state.setupSeconds, 0),
    makespan: result.operationStates.reduce((maximum, state) => Math.max(maximum, state.realEnd ?? 0), 0),
    placedOperations,
    unplacedOperations: result.operationStates.length - placedOperations,
  }
  for (const [key, expected] of Object.entries(expectedIndicators)) {
    if (result.indicators[key as keyof typeof expectedIndicators] !== expected) violations.push(`indicateur ${key} incohérent`)
  }
  if (result.status === 'OPTIMAL' && (result.objective.length === 0 || result.levelReached !== result.objective.length || result.objective.some(level => level.status !== 'OPTIMAL' || level.value === null))) {
    violations.push('optimalité globale annoncée sur une preuve lexicographique partielle')
  }
  if (result.levelReached > result.objective.length) violations.push('niveau atteint incohérent avec les passes retournées')
  for (const level of result.objective) {
    if (level.status === 'UNKNOWN' || level.status === 'INFEASIBLE') {
      if (level.value !== null) violations.push(`valeur inventée pour la passe ${level.name}`)
      continue
    }
    let expected = 0
    if (level.name === 'incompleteOrders') {
      const classCode = level.class ?? 'standard'
      expected = level.weight * [...groups].filter(([orderId, operations]) => operations[0]!.priorityClass === classCode && !completeByOrder.get(orderId)).length
    } else if (level.name === 'weightedTardiness') expected = level.weight * weightedTardinessSeconds
    else if (level.name === 'limitedMoves') expected = level.weight * stability.reduce((sum, item) => sum + item.totalPenalty, 0)
    else if (level.name === 'setupCost') expected = level.weight * expectedIndicators.setupSeconds
    else if (level.name === 'makespan') expected = level.weight * expectedIndicators.makespan
    else {
      violations.push(`objectif inconnu dans la preuve : ${level.name}`)
      continue
    }
    if (level.value !== expected) violations.push(`valeur de l'objectif ${level.name} incohérente : ${String(level.value)} != ${expected}`)
    if (level.status === 'OPTIMAL' && (level.bound !== expected || level.optimalityGap !== 0)) {
      violations.push(`borne ou écart non prouvé pour ${level.name}`)
    }
    const referenceKey = level.name === 'incompleteOrders' ? `${level.name}:${level.class ?? 'standard'}` : level.name
    if (cas.referenceObjective && referenceKey in cas.referenceObjective && level.referenceValue !== cas.referenceObjective[referenceKey]) {
      violations.push(`valeur de référence incohérente pour ${referenceKey}`)
    }
  }
  const explanations = new Map(result.orderExplanations.map(order => [order.id, order]))
  if (cas.orders && explanations.size !== cas.orders.length) violations.push('explications par OF absentes ou dupliquées')
  const optimized = [...groups.keys()].sort((a, b) => {
    const incompleteA = !completeByOrder.get(a)
    const incompleteB = !completeByOrder.get(b)
    if (incompleteA !== incompleteB) return incompleteA ? 1 : -1
    const startA = Math.min(...groups.get(a)!.map(operation => states.get(operation.id)?.firstStart ?? cas.horizon))
    const startB = Math.min(...groups.get(b)!.map(operation => states.get(operation.id)?.firstStart ?? cas.horizon))
    return startA - startB || a.localeCompare(b)
  })
  for (const raw of cas.orders ?? []) {
    const explanation = explanations.get(raw.id)
    if (!explanation) continue
    const operations = groups.get(raw.id) ?? []
    const complete = completeByOrder.get(raw.id) === true
    if (explanation.placed !== complete || explanation.tardinessSeconds !== (tardinessByOrder.get(raw.id) ?? 0)) {
      violations.push(`explication de résultat incohérente pour ${raw.id}`)
    }
    if (explanation.optimizedRank !== optimized.indexOf(raw.id) + 1) violations.push(`rang optimisé incohérent pour ${raw.id}`)
    if (complete && raw.referenceEnd !== undefined && explanation.referenceGapSeconds !== (Math.max(...operations.map(operation => states.get(operation.id)?.realEnd ?? 0)) - raw.referenceEnd)) {
      violations.push(`écart à la référence incohérent pour ${raw.id}`)
    }
    if (explanation.urgency.expired !== raw.urgency.expired || explanation.urgency.active !== raw.urgency.active) {
      violations.push(`validité d'urgence altérée pour ${raw.id}`)
    }
  }
  return violations
}

export function verifierResultatIndustriel(cas: CasIndustriel, result: ResultatIndustriel): string[] {
  const states = new Map(result.operationStates.map(state => [state.operationId, state]))
  const operations: PlanOperation[] = cas.operations.filter(operation => !operation.invalidReason).map(operation => {
    const state = states.get(operation.id)
    const fixed = operationFixe(operation)
    const fixedDuration = result.segments.filter(segment => segment.operationId === operation.id).reduce((sum, segment) => sum + segment.end - segment.start, 0)
    return {
      id: operation.id,
      orderId: operation.orderId,
      durationSeconds: state?.placed ? (fixed ? fixedDuration : state.durationSeconds) : operation.durationSeconds,
      interruptible: operation.interruptible,
      predecessors: operation.predecessors.map(predecessor => ({
        id: predecessor.operationId,
        minDelaySeconds: predecessor.minDelaySeconds,
        completedEndSeconds: predecessor.completedEndSeconds,
      })),
      earliestStartSeconds: fixed ? undefined : operation.release,
      minDelaySeconds: 0,
      slotIds: operation.eligibleSlotIds,
      setupSeconds: state?.setupSeconds ?? operation.phases.setup,
      phaseDurations: state?.placed ? state.phases : operation.phases,
      workforce: [],
      workforcePhases: operation.workforceNeeds,
      started: operation.started,
      referenceSegments: operation.referenceSegments?.map(segment => ({
        operationId: segment.operationId,
        slotId: segment.slotId,
        start: segment.start,
        end: segment.end,
        phases: segment.phases,
      })),
      createdSeconds: 0,
    }
  })
  const reservationIds = [...new Set(cas.reservations.map(reservation => reservation.operationId))]
  for (const operationId of reservationIds) {
    const segments = cas.reservations.filter(reservation => reservation.operationId === operationId)
    const phaseDurations = segments.every(segment => segment.phases) ? segments.reduce<PhaseSeconds>((total, segment) => ({
      setup: total.setup + segment.phases!.setup,
      startup: total.startup + segment.phases!.startup,
      run: total.run + segment.phases!.run,
      unallocated: total.unallocated + segment.phases!.unallocated,
    }), { setup: 0, startup: 0, run: 0, unallocated: 0 }) : undefined
    operations.push({
      id: operationId,
      orderId: segments[0]!.orderId,
      durationSeconds: segments.reduce((sum, segment) => sum + segment.end - segment.start, 0),
      interruptible: true,
      minDelaySeconds: 0,
      slotIds: [...new Set(segments.map(segment => segment.slotId))],
      setupSeconds: phaseDurations?.setup ?? 0,
      phaseDurations,
      workforce: [],
      workforcePhases: segments[0]!.workforceNeeds ?? [],
      started: true,
      createdSeconds: 0,
    })
  }
  const segments: PlanSegment[] = [...result.segments, ...result.reservations].map(segment => ({
    operationId: segment.operationId,
    slotId: segment.slotId,
    start: segment.start,
    end: segment.end,
    phases: segment.phases ?? undefined,
  }))
  const input: PlanInput = {
    horizonSeconds: cas.horizon,
    operations,
    slots: cas.slots.map(slot => ({ id: slot.id, windows: slot.windows })),
    segments,
    workforcePools: cas.workforcePools,
    zones: cas.operations.find(operation => operation.zones !== undefined)?.zones ?? { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: 0,
  }
  const conflictIds = new Set(cas.operations.filter(operation => operation.invalidReason?.code === 'LOCK_CONFLICT').map(operation => operation.id))
  const domain = verifierPlan(input).violations.filter(violation =>
    !conflictIds.has(violation.operationId ?? '') || !['CALENDAR_CAPACITY', 'FROZEN_WINDOW'].includes(violation.code),
  ).map(violation => `${violation.code}:${violation.operationId ?? violation.slotId ?? violation.poolId ?? ''}:${violation.detail}`)
  const committed = new Set([
    ...cas.reservations.map(reservation => reservation.operationId),
    ...cas.operations.filter(operation => operationFixe(operation)).map(operation => operation.id),
  ])
  const expectedWorkforce = analyserEffectifsPlan(input, committed).groups
  const workforce = JSON.stringify(expectedWorkforce) === JSON.stringify(result.workforce)
    ? []
    : ['projections du personnel incohérentes avec les entrées originales']
  const stability = expectedStability(cas, result)
  const stabilityViolations = stableJson(stability) === stableJson([...result.stability].sort((a, b) => a.operationId.localeCompare(b.operationId)))
    ? []
    : ['pénalités de stabilité incohérentes avec les segments de référence']
  for (const item of stability) {
    if (item.zone === 'gelee' && item.changed) stabilityViolations.push(`FROZEN_WINDOW:déplacement interdit pour ${item.operationId}`)
  }
  return [...domain, ...customViolations(cas, result), ...workforce, ...stabilityViolations, ...objectiveViolations(cas, result, stability)]
}
