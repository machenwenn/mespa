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
  normalizeWindows as normaliserFenetres,
  segmentCoveredBy,
  subtractWindow as soustraireFenetre,
  VERSION_REGLE_CHARGE,
  zoneTouchee,
  type ChargeOperationResult,
  type PlanSegment,
} from '@mespa/domain'
import {
  FORMAT_INDUSTRIEL,
  type BesoinHumainCas,
  type CasIndustriel,
  type OperationIndustrielle,
  type PhaseSeconds,
  type ReservationIndustrielle,
  type SegmentFixeCas,
  type SlotIndustriel,
} from '@mespa/solver-adapter'

import { projeterPriorites } from './priorites.js'

function secondesRelatives(iso: string, referenceMs: number, arrondi: 'exact' | 'superieur' | 'inferieur' = 'exact'): number {
  const millisecondes = Date.parse(iso) - referenceMs
  if (!Number.isFinite(millisecondes)) {
    throw new ErreurSimulationInput('invalid-input', `horodatage invalide : ${iso}`)
  }
  const exact = millisecondes / 1000
  const secondes = arrondi === 'superieur' ? Math.ceil(exact) : arrondi === 'inferieur' ? Math.floor(exact) : exact
  if (!Number.isSafeInteger(secondes)) throw new ErreurSimulationInput('invalid-input', `horodatage non entier en secondes : ${iso}`)
  return secondes
}

function utcMs(iso: string | undefined): number | undefined {
  return iso === undefined ? undefined : Date.parse(iso)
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
  const relatifSuperieur = (iso: string) => secondesRelatives(iso, referenceMs, 'superieur')
  const relatifInferieur = (iso: string) => secondesRelatives(iso, referenceMs, 'inferieur')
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
  const priorites = projeterPriorites(entree, chargeParOperation)
  const hintByOperation = new Map<string, PlanSegment[]>()
  for (const segment of priorites.referenceSegments) {
    const segments = hintByOperation.get(segment.operationId) ?? []
    segments.push(segment)
    hintByOperation.set(segment.operationId, segments)
  }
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
      let windows = normaliserFenetres((slot.windows ?? []).map(window => ({
        start: relatifSuperieur(window.from),
        end: relatifInferieur(window.to),
      })), horizon)
      for (const hypothesis of entree.parameters.hypotheses) {
        if (hypothesis.resourceId !== resource.id || !hypothesis.startAt || !hypothesis.endAt) continue
        const start = hypothesis.kind === 'breakdown' ? relatifInferieur(hypothesis.startAt) : relatifSuperieur(hypothesis.startAt)
        const end = hypothesis.kind === 'breakdown' ? relatifSuperieur(hypothesis.endAt) : relatifInferieur(hypothesis.endAt)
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
      windows: normaliserFenetres((commitment.windows ?? []).map(window => ({
        start: relatifSuperieur(window.from),
        end: relatifInferieur(window.to),
      })), horizon),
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
    phases?: PhaseSeconds,
    workforceNeeds: BesoinHumainCas[] = [],
  ): SegmentFixeCas => {
    const resource = resourceId ?? resourceBySlot.get(slotId)
    if (!resource) throw new ErreurSimulationInput('reference-invalid', `ressource absente pour le slot ${slotId}`)
    const start = relatif(startAt)
    const end = relatif(endAt)
    const total = phases ? phases.setup + phases.startup + phases.run + phases.unallocated : undefined
    if (workforceNeeds.some(besoin => besoin.setup + besoin.startup + besoin.run > 0) && !phases) {
      throw new ErreurSimulationInput('reference-invalid', `répartition de phases absente pour le segment fixe ${operationId}`)
    }
    if (total !== undefined && (total !== end - start || phases!.setup !== setupSeconds)) {
      throw new ErreurSimulationInput('reference-invalid', `répartition de phases incohérente pour le segment fixe ${operationId}`)
    }
    return {
      operationId,
      orderId,
      slotId,
      resourceId: resource,
      start,
      end,
      phases,
      setupKey,
      setupSeconds,
    }
  }

  const operations: OperationIndustrielle[] = []
  const reservations: ReservationIndustrielle[] = []
  const reserveActive = (operation: SimulationInput['operations'][number], external: boolean) => {
    for (const segment of activeByOperation.get(operation.id) ?? []) {
      reservations.push({
        ...fixedSegment(
          operation.id,
          operation.orderId,
          segment.slotId,
          segment.startAt,
          segment.endAt,
          operation.setupKey,
          segment.phases?.setup ?? operation.phaseDurations.setup,
          undefined,
          segment.phases,
          operation.workforceNeeds,
        ),
        external,
        baseSetupSeconds: operation.phaseDurations.setup,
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
    const zones = entree.sections.find(section => section.id === order.sectionId)?.zones
    let referenceSegments = (activeByOperation.get(op.id) ?? []).map(segment => fixedSegment(
      op.id,
      op.orderId,
      segment.slotId,
      segment.startAt,
      segment.endAt,
      op.setupKey,
      segment.phases?.setup ?? op.phaseDurations.setup,
      undefined,
      segment.phases,
      op.workforceNeeds,
    ))
    const frozenReference = zones && referenceSegments.some(segment => zoneTouchee(segment.start, segment.end, zones) === 'gelee')
    const fixedRequired = op.started || lock !== undefined || frozenReference === true
    let fixedSegments = fixedRequired ? referenceSegments : []
    let invalidReason: OperationIndustrielle['invalidReason']
    if (fixedRequired && fixedSegments.length === 0) {
      invalidReason = { code: 'LOCK_CONFLICT', detail: 'opération commencée, verrouillée ou gelée sans segment engagé à conserver' }
    } else if (fixedRequired && fixedSegments.reduce((sum, segment) => sum + segment.end - segment.start, 0) < charge.remainingSeconds) {
      invalidReason = { code: 'LOCK_CONFLICT', detail: 'segments engagés inférieurs au reste à faire validé' }
    } else if (fixedRequired && new Set(fixedSegments.map(segment => segment.slotId)).size > 1) {
      invalidReason = { code: 'LOCK_CONFLICT', detail: 'opération fixe répartie sur plusieurs slots' }
    } else if (fixedRequired && fixedSegments.some(segment => {
      const slot = slots.get(segment.slotId)
      const start = op.started ? Math.max(0, segment.start) : segment.start
      return !slot || !segmentCoveredBy({ start, end: segment.end }, slot.windows)
    })) {
      invalidReason = { code: 'LOCK_CONFLICT', detail: 'encours ou verrou incompatible avec une fermeture ou une maintenance' }
    }
    if (invalidReason) {
      for (const segment of fixedSegments) reservations.push({ ...segment, external: false, baseSetupSeconds: op.phaseDurations.setup, workforceNeeds: op.workforceNeeds })
      fixedSegments = []
      referenceSegments = []
    }
    const explicitPhases = referenceSegments.length > 0 && referenceSegments.every(segment => segment.phases !== undefined)
      ? referenceSegments.reduce<PhaseSeconds>((total, segment) => ({
          setup: total.setup + segment.phases!.setup,
          startup: total.startup + segment.phases!.startup,
          run: total.run + segment.phases!.run,
          unallocated: total.unallocated + segment.phases!.unallocated,
        }), { setup: 0, startup: 0, run: 0, unallocated: 0 })
      : undefined
    const phases = explicitPhases && explicitPhases.setup + explicitPhases.startup + explicitPhases.run + explicitPhases.unallocated === charge.remainingSeconds
      ? explicitPhases
      : phasesRestantes(charge)
    if (phases.unallocated > 0 && op.workforceNeeds.some(besoin => besoin.setup + besoin.startup + besoin.run > 0)) {
      throw new ErreurSimulationInput('reference-invalid', `répartition du reste et des besoins humains indémontrable pour ${op.id}`)
    }
    let release = Math.max(0, relatifSuperieur(op.earliestStart))
    if (!fixedRequired && zones) release = Math.max(release, zones.frozenUntilSeconds)
    const priority = priorites.parOrder.get(op.orderId)
    if (!priority) throw new ErreurSimulationInput('reference-invalid', `priorité absente pour l’OF ${op.orderId}`)
    const predecessors = op.predecessors.map(predecessor => ({
      operationId: predecessor.operationId,
      minDelaySeconds: predecessor.minDelaySeconds,
      maxDelaySeconds: predecessor.maxDelaySeconds,
      completedEndSeconds: predecessor.completedAt ? relatifSuperieur(predecessor.completedAt) : undefined,
    }))
    const knownPredecessors = new Set(predecessors.map(predecessor => predecessor.operationId))
    for (const bound of entree.externalBounds ?? []) {
      if (bound.operationId !== op.id || !bound.predecessorOperationId || knownPredecessors.has(bound.predecessorOperationId)) continue
      predecessors.push({
        operationId: bound.predecessorOperationId,
        minDelaySeconds: bound.minDelaySeconds,
        maxDelaySeconds: bound.maxDelaySeconds,
        completedEndSeconds: bound.completedAt ? relatifSuperieur(bound.completedAt) : undefined,
      })
    }
    operations.push({
      id: op.id,
      orderId: op.orderId,
      durationSeconds: charge.remainingSeconds,
      release,
      due: order.dueDate ? relatifInferieur(order.dueDate) : null,
      weight: priority.weight,
      priorityClass: priority.priorityClass,
      priorityClassRank: priority.priorityClassRank,
      referenceSegments,
      hintPlaced: (hintByOperation.get(op.id)?.length ?? 0) > 0,
      hintSegments: (hintByOperation.get(op.id) ?? []).map(segment => ({
        operationId: op.id,
        orderId: op.orderId,
        slotId: segment.slotId,
        resourceId: resourceBySlot.get(segment.slotId)!,
        start: segment.start,
        end: segment.end,
        phases: segment.phases,
        setupKey: op.setupKey,
        setupSeconds: segment.phases?.setup ?? op.phaseDurations.setup,
      })),
      zones,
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
        commitment.phases?.setup ?? commitment.setupSeconds ?? 0,
        commitment.resourceId,
        commitment.phases,
        commitment.workforceNeeds ?? [],
      ),
      external: true,
      baseSetupSeconds: commitment.setupSeconds ?? commitment.phases?.setup ?? 0,
      workforceNeeds: commitment.workforceNeeds?.map(besoin => ({ ...besoin })) ?? [],
    })
  }

  const reservationsByKey = new Map<string, { reservation: ReservationIndustrielle; signature: string }>()
  for (const reservation of reservations) {
    const key = `${reservation.operationId}:${reservation.slotId}:${reservation.start}:${reservation.end}`
    const signature = JSON.stringify({
      external: reservation.external,
      setupKey: reservation.setupKey,
      setupSeconds: reservation.setupSeconds,
      baseSetupSeconds: reservation.baseSetupSeconds,
      phases: reservation.phases,
      workforceNeeds: reservation.workforceNeeds,
    })
    const previous = reservationsByKey.get(key)
    if (previous && previous.signature !== signature) {
      throw new ErreurSimulationInput('reference-invalid', `réservations concurrentes incohérentes pour ${reservation.operationId}`)
    }
    if (!previous) reservationsByKey.set(key, { reservation, signature })
  }
  const uniqueReservations = [...reservationsByKey.values()].map(entry => entry.reservation)
    .sort((a, b) => a.start - b.start || a.operationId.localeCompare(b.operationId) || a.slotId.localeCompare(b.slotId))
  const unsupported = new Set<string>()
  if (operations.some(operation => operation.phases.unallocated > 0)) unsupported.add('remaining-phase-allocation')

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
      start: relatifSuperieur(window.from),
      end: relatifInferieur(window.to),
      headcount: window.headcount,
    }))).sort((a, b) => a.poolId.localeCompare(b.poolId) || a.start - b.start || a.end - b.end),
    parameters: {
      seed: entree.parameters.seed,
      threads: entree.parameters.threads,
      timeBudgetSeconds: entree.parameters.timeBudgetSeconds,
      deterministicTimeBudget: entree.parameters.deterministicTimeBudget,
      objective: entree.parameters.objective,
    },
    profile: { sections: entree.sections, engine: entree.engine, sourceRevision: entree.sourceRevision },
    orders: priorites.orders,
    referenceObjective: priorites.referenceObjective,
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
