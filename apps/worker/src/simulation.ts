// Construction du cas solveur depuis la photographie d'entrée persistée (MES-012).
// La photographie SimulationInput (contrats) est projetée vers le format industriel
// versionné ; les temps ISO sont convertis en secondes relatives à referenceDate.

import {
  ErreurSimulationInput,
  SimulationInput,
  consoliderPredecesseurs,
  validerSimulationInputCourante,
} from '@mespa/contracts'
import {
  calculerChargesOperations,
  ErreurCharge,
  VERSION_REGLE_CHARGE,
  type ChargeOperationResult,
} from '@mespa/domain'
import {
  FORMAT_INDUSTRIEL,
  type CasIndustriel,
  type FenetreCas,
  type OperationIndustrielle,
  type PhaseSeconds,
  type ReservationIndustrielle,
  type SegmentFixeCas,
  type SlotIndustriel,
} from '@mespa/solver-adapter'

function secondesRelatives(iso: string, referenceMs: number): number {
  const millisecondes = Date.parse(iso) - referenceMs
  if (!Number.isFinite(millisecondes) || millisecondes % 1000 !== 0) {
    throw new ErreurSimulationInput('invalid-input', `horodatage non entier en secondes : ${iso}`)
  }
  const secondes = millisecondes / 1000
  if (!Number.isSafeInteger(secondes)) throw new ErreurSimulationInput('invalid-input', `horodatage hors capacité entière : ${iso}`)
  return secondes
}

function utcMs(iso: string | undefined): number | undefined {
  return iso === undefined ? undefined : Date.parse(iso)
}

function normaliserFenetres(windows: FenetreCas[], horizon: number): FenetreCas[] {
  const sorted = windows
    .map(window => ({ start: Math.max(0, window.start), end: Math.min(horizon, window.end) }))
    .filter(window => window.end > window.start)
    .sort((a, b) => a.start - b.start || a.end - b.end)
  const result: FenetreCas[] = []
  for (const window of sorted) {
    const previous = result[result.length - 1]
    if (previous && window.start <= previous.end) previous.end = Math.max(previous.end, window.end)
    else result.push({ ...window })
  }
  return result
}

function soustraireFenetre(windows: FenetreCas[], start: number, end: number, horizon: number): FenetreCas[] {
  return normaliserFenetres(windows.flatMap(window => {
    if (end <= window.start || start >= window.end) return [window]
    const result: FenetreCas[] = []
    if (window.start < start) result.push({ start: window.start, end: Math.min(window.end, start) })
    if (window.end > end) result.push({ start: Math.max(window.start, end), end: window.end })
    return result
  }), horizon)
}

function phasesRestantes(charge: ChargeOperationResult): PhaseSeconds {
  if (charge.origin === 'charge-calculee') {
    return { setup: charge.setupSeconds, startup: charge.startupSeconds, run: charge.runSeconds, unallocated: 0 }
  }
  return { setup: 0, startup: 0, run: 0, unallocated: charge.remainingSeconds }
}

export function construireCasSolveur(payload: unknown): CasIndustriel {
  const resultat = SimulationInput.safeParse(payload)
  if (!resultat.success) {
    const issue = resultat.error.issues[0]
    const chemin = issue?.path.join('.') ?? ''
    if (chemin.includes('quantityReference')) {
      throw new ErreurCharge('quantity-reference-not-positive', 'quantité de référence positive exigée')
    }
    if (chemin.includes('efficiencyRatio')) {
      throw new ErreurCharge('efficiency-not-positive', 'efficience positive exigée')
    }
    throw new ErreurSimulationInput('invalid-input', `photographie APS invalide : ${resultat.error.issues.map(issue => issue.message).join(' ; ')}`)
  }
  const lisible = consoliderPredecesseurs(resultat.data)
  if (lisible.engine.chargeRule !== VERSION_REGLE_CHARGE) {
    throw new ErreurCharge(
      'charge-rule-stale',
      `règle de charge ${String(lisible.engine.chargeRule)} obsolète ; ${VERSION_REGLE_CHARGE} et un recalcul explicite sont requis`,
    )
  }
  let entree: SimulationInput
  try {
    entree = validerSimulationInputCourante(lisible)
  } catch (erreur) {
    if (erreur instanceof ErreurSimulationInput && erreur.code === 'reference-invalid' && erreur.message.includes('OF absent')) {
      throw new ErreurCharge('work-order-not-found', erreur.message)
    }
    throw erreur
  }
  const referenceMs = Date.parse(entree.referenceDate)
  const horizon = entree.horizonSeconds
  const relatif = (iso: string) => secondesRelatives(iso, referenceMs)
  const charges = calculerChargesOperations({
    workOrders: entree.workOrders.map(of => ({ id: of.id, quantity: of.quantity, unit: of.unit })),
    operations: entree.operations.map(op => ({
      id: op.id,
      orderId: op.orderId,
      quantityReference: op.quantityReference,
      quantityReferenceUnit: op.quantityReferenceUnit,
      rawTimeSeconds: op.rawTimeSeconds,
      setupSeconds: op.phaseDurations.setup,
      startupSeconds: op.phaseDurations.startup,
      efficiencyRatio: op.efficiencyRatio,
      derivedRunSeconds: op.derivedRunSeconds,
      started: op.started,
      remainingSeconds: op.remainingSeconds,
      remainingValidatedAtUtcMs: utcMs(op.remainingValidatedAt),
      progress: op.progress
        ? {
            conformingQuantity: op.progress.conformingQuantity,
            completedPhases: op.progress.completedPhases,
            validatedRemainingSeconds: op.progress.validatedRemainingSeconds,
            validatedAtUtcMs: utcMs(op.progress.validatedAt),
            occupied: op.progress.occupied,
            occupancyCertain: op.progress.occupancyCertain,
            workStartedAtUtcMs: utcMs(op.progress.workStartedAt),
            openWindows: op.progress.openWindows?.map(window => ({
              startUtcMs: Date.parse(window.from),
              endUtcMs: Date.parse(window.to),
            })),
          }
        : undefined,
    })),
    unitConversions: entree.quantityConversions,
    referenceDateUtcMs: referenceMs,
  })
  const chargeParOperation = new Map<string, ChargeOperationResult>(charges.map(charge => [charge.operationId, charge]))
  const orders = new Map(entree.workOrders.map(order => [order.id, order]))
  const selectedOrderIds = new Set(entree.workOrders.filter(order => order.selected !== false).map(order => order.id))
  const activeByOperation = new Map<string, NonNullable<SimulationInput['activeSegments']>>()
  for (const segment of entree.activeSegments ?? []) {
    const segments = activeByOperation.get(segment.operationId) ?? []
    segments.push(segment)
    activeByOperation.set(segment.operationId, segments)
  }

  const slots = new Map<string, SlotIndustriel>()
  const resourceBySlot = new Map<string, string>()
  for (const resource of entree.resources) {
    for (const slot of resource.slots) {
      let windows = normaliserFenetres((slot.windows ?? []).map(window => ({ start: relatif(window.from), end: relatif(window.to) })), horizon)
      for (const hypothesis of entree.parameters.hypotheses) {
        if (hypothesis.resourceId !== resource.id || !hypothesis.startAt || !hypothesis.endAt) continue
        const start = relatif(hypothesis.startAt)
        const end = relatif(hypothesis.endAt)
        if (hypothesis.kind === 'breakdown') windows = soustraireFenetre(windows, start, end, horizon)
        if (hypothesis.kind === 'overtime') windows = normaliserFenetres([...windows, { start, end }], horizon)
      }
      slots.set(slot.id, {
        id: slot.id,
        resourceId: resource.id,
        windows,
        initialSetupKey: slot.initialSetupKey ?? null,
      })
      resourceBySlot.set(slot.id, resource.id)
    }
  }
  for (const commitment of entree.externalCommitments ?? []) {
    if (!commitment.slotId || slots.has(commitment.slotId)) continue
    if (!commitment.resourceId) {
      throw new ErreurSimulationInput('reference-invalid', `ressource absente pour le slot externe ${commitment.slotId}`)
    }
    slots.set(commitment.slotId, {
      id: commitment.slotId,
      resourceId: commitment.resourceId,
      windows: normaliserFenetres((commitment.windows ?? []).map(window => ({ start: relatif(window.from), end: relatif(window.to) })), horizon),
      initialSetupKey: null,
    })
    resourceBySlot.set(commitment.slotId, commitment.resourceId)
  }

  const fixedSegment = (
    operationId: string,
    orderId: string,
    slotId: string,
    startAt: string,
    endAt: string,
    setupKey: string | undefined,
    setupSeconds: number,
    resourceId?: string,
  ): SegmentFixeCas => {
    const resource = resourceId ?? resourceBySlot.get(slotId)
    if (!resource) throw new ErreurSimulationInput('reference-invalid', `ressource absente pour le slot ${slotId}`)
    return {
      operationId,
      orderId,
      slotId,
      resourceId: resource,
      start: relatif(startAt),
      end: relatif(endAt),
      setupKey,
      setupSeconds,
    }
  }

  const operations: OperationIndustrielle[] = []
  const reservations: ReservationIndustrielle[] = []
  const reserveActive = (operation: SimulationInput['operations'][number], external: boolean) => {
    for (const segment of activeByOperation.get(operation.id) ?? []) {
      reservations.push({
        ...fixedSegment(operation.id, operation.orderId, segment.slotId, segment.startAt, segment.endAt, operation.setupKey, operation.phaseDurations.setup),
        external,
        workforceNeeds: operation.workforceNeeds,
      })
    }
  }

  for (const op of [...entree.operations].sort((a, b) => a.id.localeCompare(b.id))) {
    const charge = chargeParOperation.get(op.id)!
    const selected = selectedOrderIds.has(op.orderId)
    if (!selected || op.completedAt || charge.remainingSeconds === 0) {
      reserveActive(op, false)
      continue
    }
    const order = orders.get(op.orderId)!
    const lock = entree.locks.find(candidate => candidate.operationId === op.id)
    const fixedRequired = op.started || lock !== undefined
    let fixedSegments = fixedRequired
      ? (activeByOperation.get(op.id) ?? []).map(segment => fixedSegment(op.id, op.orderId, segment.slotId, segment.startAt, segment.endAt, op.setupKey, op.phaseDurations.setup))
      : []
    let invalidReason: OperationIndustrielle['invalidReason']
    if (fixedRequired && fixedSegments.length === 0) {
      invalidReason = { code: 'LOCK_CONFLICT', detail: 'opération commencée ou verrouillée sans segment engagé à conserver' }
    } else if (fixedRequired && fixedSegments.reduce((sum, segment) => sum + segment.end - segment.start, 0) < charge.remainingSeconds) {
      invalidReason = { code: 'LOCK_CONFLICT', detail: 'segments engagés inférieurs au reste à faire validé' }
    } else if (fixedRequired && new Set(fixedSegments.map(segment => segment.slotId)).size > 1) {
      invalidReason = { code: 'LOCK_CONFLICT', detail: 'opération fixe répartie sur plusieurs slots' }
    }
    if (invalidReason) {
      for (const segment of fixedSegments) reservations.push({ ...segment, external: false, workforceNeeds: op.workforceNeeds })
      fixedSegments = []
    }
    const phases = phasesRestantes(charge)
    let release = Math.max(0, relatif(op.earliestStart))
    const zones = entree.sections.find(section => section.id === order.sectionId)?.zones
    if (!op.started && !lock && zones) release = Math.max(release, zones.frozenUntilSeconds)
    const urgencyHypothesis = [...entree.parameters.hypotheses].reverse().find(hypothesis => hypothesis.kind === 'urgency' && hypothesis.workOrderId === op.orderId)
    const baseUrgencyActive = order.urgency?.declared === true && (!order.urgency.validUntil || Date.parse(order.urgency.validUntil) > referenceMs)
    const predecessors = op.predecessors.map(predecessor => ({
      operationId: predecessor.operationId,
      minDelaySeconds: predecessor.minDelaySeconds,
      maxDelaySeconds: predecessor.maxDelaySeconds,
      completedEndSeconds: predecessor.completedAt ? relatif(predecessor.completedAt) : undefined,
    }))
    const knownPredecessors = new Set(predecessors.map(predecessor => predecessor.operationId))
    for (const bound of entree.externalBounds ?? []) {
      if (bound.operationId !== op.id || !bound.predecessorOperationId || knownPredecessors.has(bound.predecessorOperationId)) continue
      predecessors.push({
        operationId: bound.predecessorOperationId,
        minDelaySeconds: bound.minDelaySeconds,
        maxDelaySeconds: bound.maxDelaySeconds,
        completedEndSeconds: bound.completedAt ? relatif(bound.completedAt) : undefined,
      })
    }
    operations.push({
      id: op.id,
      orderId: op.orderId,
      durationSeconds: charge.remainingSeconds,
      release,
      due: op.deadline ? relatif(op.deadline) : null,
      weight: urgencyHypothesis?.weight ?? (baseUrgencyActive ? order.urgency?.weight ?? 1 : 1),
      interruptible: op.interruptible,
      eligibleSlotIds: [...op.eligibleSlotIds].sort(),
      phases,
      predecessors,
      setupKey: phases.unallocated > 0 ? undefined : op.setupKey,
      started: op.started,
      fixedRequired: fixedRequired && !invalidReason,
      fixedSegments,
      invalidReason,
      workforceNeeds: op.workforceNeeds.map(besoin => ({ ...besoin })),
    })
  }

  for (const commitment of entree.externalCommitments ?? []) {
    if (!commitment.slotId) throw new ErreurSimulationInput('reference-invalid', `slot absent pour l'engagement externe ${commitment.operationId}`)
    reservations.push({
      ...fixedSegment(
        commitment.operationId,
        commitment.orderId,
        commitment.slotId,
        commitment.startAt,
        commitment.endAt,
        commitment.setupKey,
        commitment.setupSeconds ?? 0,
        commitment.resourceId,
      ),
      external: true,
      workforceNeeds: commitment.workforceNeeds?.map(besoin => ({ ...besoin })) ?? [],
    })
  }

  const uniqueReservations = [...new Map(reservations.map(reservation => [
    `${reservation.operationId}:${reservation.slotId}:${reservation.start}:${reservation.end}`,
    reservation,
  ])).values()].sort((a, b) => a.start - b.start || a.operationId.localeCompare(b.operationId) || a.slotId.localeCompare(b.slotId))
  const unsupported = new Set<string>()
  if (operations.some(operation => operation.phases.unallocated > 0)) unsupported.add('remaining-phase-allocation')
  const workforceUsed = operations.some(operation => operation.workforceNeeds.some(besoin => besoin.setup + besoin.startup + besoin.run > 0)) ||
    uniqueReservations.some(reservation => reservation.workforceNeeds?.some(besoin => besoin.setup + besoin.startup + besoin.run > 0))
  if (workforceUsed) unsupported.add('workforce-phases')
  if (entree.sections.some(section => section.priorities.length > 0)) unsupported.add('priority-profile')
  if (entree.sections.some(section => (section.zones?.limitedUntilSeconds ?? 0) > (section.zones?.frozenUntilSeconds ?? 0))) unsupported.add('limited-moves')
  if (entree.parameters.objective.levels.some(level => level.name === 'limitedMoves')) unsupported.add('profile-objectives')

  return {
    format: FORMAT_INDUSTRIEL,
    caseId: entree.inputId,
    unit: 'second',
    horizon,
    slots: [...slots.values()].sort((a, b) => a.id.localeCompare(b.id)),
    operations,
    reservations: uniqueReservations,
    setupRules: (entree.setupRules ?? []).map(rule => ({ ...rule })).sort((a, b) => a.id.localeCompare(b.id)),
    workforcePools: entree.workforcePools.flatMap(pool => pool.windows.map(window => ({
      poolId: pool.id,
      start: relatif(window.from),
      end: relatif(window.to),
      headcount: window.headcount,
    }))),
    parameters: {
      seed: entree.parameters.seed,
      threads: entree.parameters.threads,
      timeBudgetSeconds: entree.parameters.timeBudgetSeconds,
      objective: entree.parameters.objective,
    },
    profile: { sections: entree.sections, engine: entree.engine, sourceRevision: entree.sourceRevision },
    allowPartial: true,
    engagementAllowed: false,
    unsupportedConstraints: [...unsupported].sort(),
    expected: {
      chargeRuleVersion: VERSION_REGLE_CHARGE,
      snapshotVersion: entree.snapshotVersion,
      sourceRevision: entree.sourceRevision,
      hypotheses: entree.parameters.hypotheses,
      diagnostics: entree.diagnostics,
      locks: entree.locks,
      planVersions: entree.planVersions,
      externalCommitments: entree.externalCommitments,
      operations: charges.map(charge => ({
        operationId: charge.operationId,
        orderId: charge.orderId,
        totalSeconds: charge.totalSeconds,
        setupSeconds: charge.setupSeconds,
        startupSeconds: charge.startupSeconds,
        runSeconds: charge.runSeconds,
        remainingSeconds: charge.remainingSeconds,
        origin: charge.origin,
        reservationConservee: charge.reservationConservee,
        ruleVersion: charge.ruleVersion,
      })),
    },
  }
}
