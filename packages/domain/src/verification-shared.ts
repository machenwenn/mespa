import {
  canonicalize,
  fingerprint,
  type SimulationInput,
  type SolutionVerification,
  type SolverStatus,
  type VerificationCode,
  type VerificationViolation,
} from '@mespa/contracts'

import { calculerChargesOperations, type ChargeOperationResult } from './avancement.js'
import type {
  PhaseSeconds,
  PlanOperation,
  PlanPredecessor,
  PlanSegment,
  WindowSec,
  ZonesStabilite,
} from './plan.js'
import { analyserEffectifsPlan, phaseSecondsTotal } from './workforce.js'
import { zoneTouchee } from './zones.js'

export const SOLUTION_CONTROLLER_VERSION = 'VER-02-1.1.0'
export const STATUSES: SolverStatus[] = ['OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN']
export const PHASES = ['setup', 'startup', 'run', 'unallocated'] as const
export const NON_PHYSICAL_CODES = new Set<VerificationCode>([
  'INDICATOR_MISMATCH',
  'OBJECTIVE_MISMATCH',
  'OPTIMALITY_PROOF_MISMATCH',
  'COMPLETENESS_MISMATCH',
  'SOLVER_STATUS_UNKNOWN',
  'SOLVER_STATUS_INFEASIBLE',
  'CONTROLLER_VERSION_STALE',
  'FINGERPRINT_MISMATCH',
  'PROOF_MISMATCH',
  'UNSUPPORTED_CONSTRAINT',
  'WORKFORCE_PROJECTION_MISMATCH',
  'STABILITY_MISMATCH',
  'UNPLACED_REASON_MISSING',
])

export type ViolationTarget = {
  operationId?: string
  orderId?: string
  slotId?: string
  poolId?: string
  interval?: { start: number; end: number }
  expected?: unknown
  observed?: unknown
}

export type AddViolation = (
  code: VerificationCode,
  entity: VerificationViolation['entity'],
  entityId: string,
  detail: string,
  target?: ViolationTarget,
) => void

export interface RawSegment {
  index: number
  operationId: string
  orderId: string
  slotId: string
  resourceId: string
  start: number
  end: number
  phases: PhaseSeconds | null
  fixed: boolean
}

export interface RawState {
  operationId: string
  orderId: string
  placed: boolean
  slotId?: string
  firstStart?: number
  realEnd?: number
  setupSeconds: number
  durationSeconds: number
  phases: PhaseSeconds
}

export interface SlotContext {
  id: string
  resourceId: string
  windows: WindowSec[]
  initialSetupKey: string | null
}

export interface OperationContext {
  source: SimulationInput['operations'][number]
  order: SimulationInput['workOrders'][number]
  section: SimulationInput['sections'][number]
  lock: SimulationInput['locks'][number] | undefined
  charge: ChargeOperationResult
  selected: boolean
  fixed: boolean
  invalidCode?: VerificationCode
  reference: PlanSegment[]
  phases: PhaseSeconds
  zones: ZonesStabilite
  predecessors: PlanPredecessor[]
}

export interface ReservationContext {
  operationId: string
  orderId: string
  sectionId: string
  slotId: string
  resourceId: string
  start: number
  end: number
  phases: PhaseSeconds | undefined
  fixed: true
  setupKey?: string
  setupSeconds: number
  baseSetupSeconds: number
  workforceNeeds: SimulationInput['operations'][number]['workforceNeeds']
  eligibleSlotIds: string[]
  interruptible: boolean
  started: boolean
  createdSeconds: number
  external: boolean
}

export interface OriginalContext {
  input: SimulationInput
  referenceMs: number
  operations: Map<string, OperationContext>
  expectedIds: Set<string>
  slots: Map<string, SlotContext>
  reservations: ReservationContext[]
}

export interface RawReason {
  code: string
  detail: string
  params?: Record<string, string | number | boolean>
}

export interface RawResult {
  value: Record<string, unknown>
  status: SolverStatus
  segments: RawSegment[]
  reservations: RawSegment[]
  states: Map<string, RawState>
  unplaced: Map<string, RawReason[]>
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function withoutVerification(value: unknown): unknown {
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'verification'))
}

export function solutionResultFingerprint(value: unknown): string {
  return fingerprint(withoutVerification(value))
}

export function relative(iso: string | undefined, referenceMs: number): number | undefined {
  return iso === undefined ? undefined : (Date.parse(iso) - referenceMs) / 1000
}

function utcMs(iso: string | undefined): number | undefined {
  return iso === undefined ? undefined : Date.parse(iso)
}

export function totalPhases(phases: PhaseSeconds): number {
  return phaseSecondsTotal(phases)
}

export function emptyPhases(): PhaseSeconds {
  return { setup: 0, startup: 0, run: 0, unallocated: 0 }
}

export function sumPhases(segments: { phases?: PhaseSeconds | null }[]): PhaseSeconds | undefined {
  if (!segments.every(segment => segment.phases)) return undefined
  return segments.reduce<PhaseSeconds>((total, segment) => ({
    setup: total.setup + segment.phases!.setup,
    startup: total.startup + segment.phases!.startup,
    run: total.run + segment.phases!.run,
    unallocated: total.unallocated + segment.phases!.unallocated,
  }), emptyPhases())
}

export function normalizeWindows(windows: WindowSec[], horizon: number): WindowSec[] {
  const sorted = windows
    .map(window => ({ start: Math.max(0, window.start), end: Math.min(horizon, window.end) }))
    .filter(window => window.end > window.start)
    .sort((a, b) => a.start - b.start || a.end - b.end)
  const result: WindowSec[] = []
  for (const window of sorted) {
    const previous = result[result.length - 1]
    if (previous && window.start <= previous.end) previous.end = Math.max(previous.end, window.end)
    else result.push({ ...window })
  }
  return result
}

export function subtractWindow(windows: WindowSec[], start: number, end: number, horizon: number): WindowSec[] {
  return normalizeWindows(windows.flatMap(window => {
    if (end <= window.start || start >= window.end) return [window]
    const result: WindowSec[] = []
    if (window.start < start) result.push({ start: window.start, end: Math.min(window.end, start) })
    if (window.end > end) result.push({ start: Math.max(window.start, end), end: window.end })
    return result
  }), horizon)
}

export function covered(segment: { start: number; end: number }, windows: WindowSec[]): boolean {
  let remaining = segment.end - segment.start
  for (const window of windows) {
    const start = Math.max(window.start, segment.start)
    const end = Math.min(window.end, segment.end)
    if (end > start) remaining -= end - start
  }
  return remaining <= 0
}

export function segmentKey(segment: {
  operationId: string
  orderId?: string
  slotId: string
  resourceId?: string
  start: number
  end: number
  phases?: PhaseSeconds | null
  fixed?: boolean
}): string {
  return canonicalize({
    operationId: segment.operationId,
    orderId: segment.orderId,
    slotId: segment.slotId,
    resourceId: segment.resourceId,
    start: segment.start,
    end: segment.end,
    phases: segment.phases ?? null,
    fixed: segment.fixed,
  })
}

export function buildOriginalContext(input: SimulationInput): OriginalContext {
  const referenceMs = Date.parse(input.referenceDate)
  const charges = calculerChargesOperations({
    workOrders: input.workOrders.map(order => ({ id: order.id, quantity: order.quantity, unit: order.unit })),
    operations: input.operations.map(operation => ({
      id: operation.id,
      orderId: operation.orderId,
      quantityReference: operation.quantityReference,
      quantityReferenceUnit: operation.quantityReferenceUnit,
      rawTimeSeconds: operation.rawTimeSeconds,
      setupSeconds: operation.phaseDurations.setup,
      startupSeconds: operation.phaseDurations.startup,
      efficiencyRatio: operation.efficiencyRatio,
      derivedRunSeconds: operation.derivedRunSeconds,
      started: operation.started,
      remainingSeconds: operation.remainingSeconds,
      remainingValidatedAtUtcMs: utcMs(operation.remainingValidatedAt),
      progress: operation.progress ? {
        conformingQuantity: operation.progress.conformingQuantity,
        completedPhases: operation.progress.completedPhases,
        validatedRemainingSeconds: operation.progress.validatedRemainingSeconds,
        validatedAtUtcMs: utcMs(operation.progress.validatedAt),
        occupied: operation.progress.occupied,
        occupancyCertain: operation.progress.occupancyCertain,
        workStartedAtUtcMs: utcMs(operation.progress.workStartedAt),
        openWindows: operation.progress.openWindows?.map(window => ({
          startUtcMs: Date.parse(window.from),
          endUtcMs: Date.parse(window.to),
        })),
      } : undefined,
    })),
    unitConversions: input.quantityConversions,
    referenceDateUtcMs: referenceMs,
  })
  const chargeByOperation = new Map(charges.map(charge => [charge.operationId, charge]))
  const orderById = new Map(input.workOrders.map(order => [order.id, order]))
  const sectionById = new Map(input.sections.map(section => [section.id, section]))
  const selectedOrderIds = new Set(input.workOrders.filter(order => order.selected !== false).map(order => order.id))
  const activeByOperation = new Map<string, NonNullable<SimulationInput['activeSegments']>>()
  for (const segment of input.activeSegments ?? []) {
    const segments = activeByOperation.get(segment.operationId) ?? []
    segments.push(segment)
    activeByOperation.set(segment.operationId, segments)
  }
  const slots = new Map<string, SlotContext>()
  for (const resource of input.resources) {
    for (const slot of resource.slots) {
      let windows = normalizeWindows((slot.windows ?? []).map(window => ({
        start: relative(window.from, referenceMs)!,
        end: relative(window.to, referenceMs)!,
      })), input.horizonSeconds)
      for (const hypothesis of input.parameters.hypotheses) {
        if (hypothesis.resourceId !== resource.id || !hypothesis.startAt || !hypothesis.endAt) continue
        const start = relative(hypothesis.startAt, referenceMs)!
        const end = relative(hypothesis.endAt, referenceMs)!
        if (hypothesis.kind === 'breakdown') windows = subtractWindow(windows, start, end, input.horizonSeconds)
        if (hypothesis.kind === 'overtime') windows = normalizeWindows([...windows, { start, end }], input.horizonSeconds)
      }
      slots.set(slot.id, {
        id: slot.id,
        resourceId: resource.id,
        windows,
        initialSetupKey: slot.initialSetupKey ?? null,
      })
    }
  }
  for (const commitment of input.externalCommitments ?? []) {
    if (!commitment.slotId || slots.has(commitment.slotId)) continue
    if (!commitment.resourceId) throw new Error(`ressource absente pour le slot externe ${commitment.slotId}`)
    slots.set(commitment.slotId, {
      id: commitment.slotId,
      resourceId: commitment.resourceId,
      windows: normalizeWindows((commitment.windows ?? []).map(window => ({
        start: relative(window.from, referenceMs)!,
        end: relative(window.to, referenceMs)!,
      })), input.horizonSeconds),
      initialSetupKey: null,
    })
  }
  const operations = new Map<string, OperationContext>()
  const expectedIds = new Set<string>()
  for (const source of input.operations) {
    const order = orderById.get(source.orderId)!
    const section = sectionById.get(order.sectionId)!
    const charge = chargeByOperation.get(source.id)!
    const selected = selectedOrderIds.has(order.id) && !source.completedAt && charge.remainingSeconds > 0
    const reference = (activeByOperation.get(source.id) ?? []).map(segment => ({
      operationId: source.id,
      slotId: segment.slotId,
      start: relative(segment.startAt, referenceMs)!,
      end: relative(segment.endAt, referenceMs)!,
      phases: segment.phases,
    }))
    const lock = input.locks.find(candidate => candidate.operationId === source.id)
    const zones = section.zones!
    const fixedRequired = selected && (
      source.started || lock !== undefined || reference.some(segment => zoneTouchee(segment.start, segment.end, zones) === 'gelee')
    )
    let invalidCode: VerificationCode | undefined
    if (fixedRequired && reference.length === 0) invalidCode = 'LOCK_CONFLICT'
    else if (fixedRequired && reference.reduce((sum, segment) => sum + segment.end - segment.start, 0) < charge.remainingSeconds) invalidCode = 'LOCK_CONFLICT'
    else if (fixedRequired && new Set(reference.map(segment => segment.slotId)).size > 1) invalidCode = 'LOCK_CONFLICT'
    else if (fixedRequired && reference.some(segment => {
      const slot = slots.get(segment.slotId)
      return !slot || !covered({ start: source.started ? Math.max(0, segment.start) : segment.start, end: segment.end }, slot.windows)
    })) invalidCode = 'LOCK_CONFLICT'
    const explicitPhases = reference.length > 0 ? sumPhases(reference) : undefined
    const phases = explicitPhases && totalPhases(explicitPhases) === charge.remainingSeconds
      ? explicitPhases
      : charge.origin === 'charge-calculee'
        ? { setup: charge.setupSeconds, startup: charge.startupSeconds, run: charge.runSeconds, unallocated: 0 }
        : { setup: 0, startup: 0, run: 0, unallocated: charge.remainingSeconds }
    const predecessors: PlanPredecessor[] = source.predecessors.map(predecessor => ({
      id: predecessor.operationId,
      minDelaySeconds: predecessor.minDelaySeconds,
      maxDelaySeconds: predecessor.maxDelaySeconds,
      completedEndSeconds: relative(predecessor.completedAt, referenceMs),
    }))
    const known = new Set(predecessors.map(predecessor => predecessor.id))
    for (const bound of input.externalBounds ?? []) {
      if (bound.operationId !== source.id || !bound.predecessorOperationId || known.has(bound.predecessorOperationId)) continue
      predecessors.push({
        id: bound.predecessorOperationId,
        minDelaySeconds: bound.minDelaySeconds,
        maxDelaySeconds: bound.maxDelaySeconds,
        completedEndSeconds: relative(bound.completedAt, referenceMs),
      })
    }
    if (selected) expectedIds.add(source.id)
    operations.set(source.id, {
      source,
      order,
      section,
      lock,
      charge,
      selected,
      fixed: fixedRequired && !invalidCode,
      invalidCode,
      reference,
      phases,
      zones,
      predecessors,
    })
  }
  const reservations: ReservationContext[] = []
  const reservationKeys = new Map<string, string>()
  const addReservation = (reservation: ReservationContext) => {
    const key = `${reservation.operationId}:${reservation.slotId}:${reservation.start}:${reservation.end}`
    const signature = canonicalize(reservation)
    if (reservationKeys.has(key) && reservationKeys.get(key) !== signature) {
      throw new Error(`réservations concurrentes incohérentes pour ${reservation.operationId}`)
    }
    if (!reservationKeys.has(key)) {
      reservationKeys.set(key, signature)
      reservations.push(reservation)
    }
  }
  for (const operation of operations.values()) {
    if (operation.selected && !operation.invalidCode) continue
    for (const segment of operation.reference) {
      const slot = slots.get(segment.slotId)
      if (!slot) throw new Error(`slot ${segment.slotId} absent pour ${operation.source.id}`)
      addReservation({
        operationId: operation.source.id,
        orderId: operation.order.id,
        sectionId: operation.section.id,
        slotId: segment.slotId,
        resourceId: slot.resourceId,
        start: segment.start,
        end: segment.end,
        phases: segment.phases,
        fixed: true,
        setupKey: operation.source.setupKey,
        setupSeconds: segment.phases?.setup ?? operation.source.phaseDurations.setup,
        baseSetupSeconds: operation.source.phaseDurations.setup,
        workforceNeeds: operation.source.workforceNeeds,
        eligibleSlotIds: operation.source.eligibleSlotIds,
        interruptible: operation.source.interruptible,
        started: operation.source.started,
        createdSeconds: relative(operation.order.createdAt, referenceMs)!,
        external: false,
      })
    }
  }
  for (const commitment of input.externalCommitments ?? []) {
    const slot = slots.get(commitment.slotId!)!
    addReservation({
      operationId: commitment.operationId,
      orderId: commitment.orderId,
      sectionId: commitment.sectionId,
      slotId: commitment.slotId!,
      resourceId: slot.resourceId,
      start: relative(commitment.startAt, referenceMs)!,
      end: relative(commitment.endAt, referenceMs)!,
      phases: commitment.phases,
      fixed: true,
      setupKey: commitment.setupKey,
      setupSeconds: commitment.phases?.setup ?? commitment.setupSeconds ?? 0,
      baseSetupSeconds: commitment.setupSeconds ?? commitment.phases?.setup ?? 0,
      workforceNeeds: commitment.workforceNeeds ?? [],
      eligibleSlotIds: commitment.eligibleSlotIds ?? [commitment.slotId!],
      interruptible: commitment.interruptible ?? true,
      started: commitment.started ?? false,
      createdSeconds: relative(commitment.createdAt, referenceMs) ?? 0,
      external: true,
    })
  }
  return { input, referenceMs, operations, expectedIds, slots, reservations }
}

export function parsePhases(value: unknown, label: string, add: AddViolation, target: ViolationTarget): PhaseSeconds | null | undefined {
  if (value === null) return null
  if (!isRecord(value)) {
    add('RESULT_STRUCTURE', 'segment', label, 'répartition de phases invalide', target)
    return undefined
  }
  const phases = emptyPhases()
  for (const phase of PHASES) {
    const duration = value[phase]
    if (typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration < 0) {
      add('NON_INTEGER_TIME', 'segment', label, `phase ${phase} entière positive ou nulle requise`, { ...target, observed: duration })
      return undefined
    }
    phases[phase] = duration
  }
  return phases
}

export function parseSegment(value: unknown, collection: string, position: number, horizon: number, add: AddViolation): RawSegment | undefined {
  const label = `${collection}[${position}]`
  if (!isRecord(value)) {
    add('RESULT_STRUCTURE', 'segment', label, 'segment brut invalide')
    return undefined
  }
  const target: ViolationTarget = {
    operationId: typeof value.operationId === 'string' ? value.operationId : undefined,
    orderId: typeof value.orderId === 'string' ? value.orderId : undefined,
    slotId: typeof value.slotId === 'string' ? value.slotId : undefined,
  }
  for (const key of ['operationId', 'orderId', 'slotId', 'resourceId'] as const) {
    if (typeof value[key] !== 'string' || value[key].length === 0) {
      add('RESULT_STRUCTURE', 'segment', label, `${key} requis`, target)
      return undefined
    }
  }
  if (typeof value.fixed !== 'boolean') {
    add('RESULT_STRUCTURE', 'segment', label, 'indicateur fixed booléen requis', target)
    return undefined
  }
  if (value.index !== position) {
    add('RESULT_STRUCTURE', 'segment', label, 'index de segment non contigu', { ...target, expected: position, observed: value.index })
  }
  const numbers: number[] = []
  for (const key of ['index', 'start', 'end'] as const) {
    const number = value[key]
    if (typeof number !== 'number' || !Number.isSafeInteger(number)) {
      add('NON_INTEGER_TIME', 'segment', label, `${key} entier requis`, { ...target, observed: number })
      return undefined
    }
    numbers.push(number)
  }
  const start = numbers[1]!
  const end = numbers[2]!
  if (end <= start) {
    add('NEGATIVE_DURATION', 'segment', label, 'durée positive requise', { ...target, interval: { start, end }, expected: '> 0', observed: end - start })
    return undefined
  }
  if (end > horizon) {
    add('OUTSIDE_HORIZON', 'segment', label, 'segment au-delà de l’horizon', { ...target, interval: { start, end }, expected: horizon, observed: end })
  }
  const phases = parsePhases(value.phases, label, add, { ...target, interval: { start, end } })
  if (phases === undefined) return undefined
  if (phases && totalPhases(phases) !== end - start) {
    add('PHASE_DURATION_MISMATCH', 'segment', label, 'somme des phases différente de la durée', {
      ...target,
      interval: { start, end },
      expected: end - start,
      observed: totalPhases(phases),
    })
  }
  return {
    index: value.index as number,
    operationId: value.operationId as string,
    orderId: value.orderId as string,
    slotId: value.slotId as string,
    resourceId: value.resourceId as string,
    start,
    end,
    phases,
    fixed: value.fixed as boolean,
  }
}

export function parseState(value: unknown, position: number, add: AddViolation): RawState | undefined {
  const label = `operationStates[${position}]`
  if (!isRecord(value)) {
    add('RESULT_STRUCTURE', 'operation', label, 'état d’opération invalide')
    return undefined
  }
  const target: ViolationTarget = {
    operationId: typeof value.operationId === 'string' ? value.operationId : undefined,
    orderId: typeof value.orderId === 'string' ? value.orderId : undefined,
    slotId: typeof value.slotId === 'string' ? value.slotId : undefined,
  }
  if (typeof value.operationId !== 'string' || typeof value.orderId !== 'string' || typeof value.placed !== 'boolean') {
    add('RESULT_STRUCTURE', 'operation', label, 'identifiants et état placed requis', target)
    return undefined
  }
  for (const key of ['setupSeconds', 'durationSeconds'] as const) {
    const number = value[key]
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0) {
      add('NON_INTEGER_TIME', 'operation', label, `${key} entier positif ou nul requis`, { ...target, observed: number })
      return undefined
    }
  }
  for (const key of ['firstStart', 'realEnd'] as const) {
    if (value[key] === undefined) continue
    const number = value[key]
    if (typeof number !== 'number' || !Number.isSafeInteger(number)) {
      add('NON_INTEGER_TIME', 'operation', label, `${key} entier requis`, { ...target, observed: number })
      return undefined
    }
  }
  if (value.placed && (value.durationSeconds as number) <= 0) {
    add('NEGATIVE_DURATION', 'operation', label, 'durée placed positive requise', target)
    return undefined
  }
  const phases = parsePhases(value.phases, label, add, target)
  if (!phases) return undefined
  return {
    operationId: value.operationId,
    orderId: value.orderId,
    placed: value.placed,
    slotId: value.slotId === undefined ? undefined : String(value.slotId),
    firstStart: value.firstStart as number | undefined,
    realEnd: value.realEnd as number | undefined,
    setupSeconds: value.setupSeconds as number,
    durationSeconds: value.durationSeconds as number,
    phases,
  }
}

export function records(value: unknown, label: string, add: AddViolation): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    add('RESULT_STRUCTURE', 'result', label, 'tableau requis')
    return []
  }
  return value.map((entry, index) => {
    if (!isRecord(entry)) {
      add('RESULT_STRUCTURE', 'result', `${label}[${index}]`, 'objet requis')
      return {}
    }
    return entry
  })
}

export function planSegment(segment: RawSegment): PlanSegment {
  return {
    operationId: segment.operationId,
    slotId: segment.slotId,
    start: segment.start,
    end: segment.end,
    phases: segment.phases ?? undefined,
  }
}

export function reservationPlanSegment(reservation: ReservationContext): PlanSegment {
  return {
    operationId: reservation.operationId,
    slotId: reservation.slotId,
    start: reservation.start,
    end: reservation.end,
    phases: reservation.phases,
  }
}

export function operationPlanOperation(operation: OperationContext, referenceMs: number): PlanOperation {
  const earliestStart = relative(operation.source.earliestStart, referenceMs)
  return {
    id: operation.source.id,
    orderId: operation.order.id,
    durationSeconds: operation.charge.remainingSeconds,
    interruptible: operation.source.interruptible,
    predecessors: operation.predecessors,
    earliestStartSeconds: operation.fixed
      ? earliestStart
      : Math.max(0, earliestStart ?? 0, operation.zones.frozenUntilSeconds),
    minDelaySeconds: 0,
    slotIds: operation.source.eligibleSlotIds,
    setupKey: operation.phases.unallocated > 0 ? undefined : operation.source.setupKey,
    setupSeconds: operation.phases.setup,
    phaseDurations: operation.phases,
    workforce: operation.source.workforceNeeds.map(need => ({ poolId: need.poolId, count: need.run })),
    workforcePhases: operation.source.workforceNeeds,
    pauseRule: operation.source.pauseRule,
    started: operation.source.started,
    referenceSegments: operation.reference,
    locked: operation.lock ? {
      slotId: operation.lock.slotId,
      start: relative(operation.lock.startAt, referenceMs)!,
      end: relative(operation.lock.endAt, referenceMs)!,
    } : undefined,
    dueSeconds: relative(operation.order.dueDate, referenceMs),
    urgent: operation.order.urgency?.declared === true && (
      !operation.order.urgency.validUntil || Date.parse(operation.order.urgency.validUntil) > referenceMs
    ),
    createdSeconds: relative(operation.order.createdAt, referenceMs)!,
  }
}

export function reservationPlanOperation(reservations: ReservationContext[]): PlanOperation {
  const first = reservations[0]!
  const segments = reservations.map(reservationPlanSegment)
  return {
    id: first.operationId,
    orderId: first.orderId,
    durationSeconds: reservations.reduce((sum, reservation) => sum + reservation.end - reservation.start, 0),
    interruptible: first.interruptible,
    predecessors: [],
    minDelaySeconds: 0,
    slotIds: [...new Set(reservations.map(reservation => reservation.slotId))],
    setupKey: first.setupKey,
    setupSeconds: reservations.reduce((sum, reservation) => sum + reservation.setupSeconds, 0),
    baseSetupSeconds: first.baseSetupSeconds,
    phaseDurations: sumPhases(segments),
    workforce: first.workforceNeeds.map(need => ({ poolId: need.poolId, count: need.run })),
    workforcePhases: first.workforceNeeds,
    started: true,
    referenceSegments: segments,
    createdSeconds: first.createdSeconds,
  }
}

export function buildPlanInput(context: OriginalContext, segments: RawSegment[], reservations: RawSegment[]): {
  input: Parameters<typeof analyserEffectifsPlan>[0]
  committed: Set<string>
} {
  const operations = new Map<string, PlanOperation>()
  for (const operation of context.operations.values()) {
    if (operation.selected) operations.set(operation.source.id, operationPlanOperation(operation, context.referenceMs))
  }
  const reservationGroups = new Map<string, ReservationContext[]>()
  for (const reservation of context.reservations) {
    const group = reservationGroups.get(reservation.operationId) ?? []
    group.push(reservation)
    reservationGroups.set(reservation.operationId, group)
  }
  for (const [operationId, group] of reservationGroups) {
    if (!operations.has(operationId)) operations.set(operationId, reservationPlanOperation(group))
  }
  const committed = new Set<string>([
    ...context.reservations.map(reservation => reservation.operationId),
    ...[...context.operations.values()].filter(operation => operation.fixed).map(operation => operation.source.id),
  ])
  return {
    input: {
      horizonSeconds: context.input.horizonSeconds,
      operations: [...operations.values()],
      slots: [...context.slots.values()].map(slot => ({
        id: slot.id,
        windows: slot.windows,
        initialSetupKey: slot.initialSetupKey ?? null,
      })),
      setupRules: (context.input.setupRules ?? []).map(rule => ({
        fromSetupKey: rule.fromSetupKey,
        toSetupKey: rule.toSetupKey,
        setupSeconds: rule.setupSeconds,
      })),
      segments: [...segments, ...reservations].map(planSegment),
      workforcePools: context.input.workforcePools.flatMap(pool => pool.windows.map(window => ({
        poolId: pool.id,
        start: relative(window.from, context.referenceMs)!,
        end: relative(window.to, context.referenceMs)!,
        headcount: window.headcount,
      }))),
      zones: context.input.sections[0]!.zones!,
      nowSeconds: 0,
    },
    committed,
  }
}

export function sortedViolations(violations: VerificationViolation[]): VerificationViolation[] {
  const unique = new Map<string, VerificationViolation>()
  for (const violation of violations) unique.set(canonicalize(violation), violation)
  return [...unique.values()].sort((a, b) =>
    a.code.localeCompare(b.code) ||
    a.entity.localeCompare(b.entity) ||
    a.entityId.localeCompare(b.entityId) ||
    (a.operationId ?? '').localeCompare(b.operationId ?? '') ||
    (a.interval?.start ?? 0) - (b.interval?.start ?? 0) ||
    (a.interval?.end ?? 0) - (b.interval?.end ?? 0) ||
    a.detail.localeCompare(b.detail),
  )
}

export function finalizeVerification(input: {
  input: SimulationInput
  result: unknown
  checkedAt: Date
  status: SolverStatus
  complete: boolean
  violations: VerificationViolation[]
}): SolutionVerification {
  const violations = sortedViolations(input.violations)
  const physicalValid = violations.every(violation => NON_PHYSICAL_CODES.has(violation.code))
  const accepted = violations.length === 0 && ['OPTIMAL', 'FEASIBLE'].includes(input.status)
  return {
    schemaVersion: 1,
    controllerVersion: SOLUTION_CONTROLLER_VERSION,
    decision: accepted ? 'ACCEPTED' : 'REJECTED',
    physicalValid,
    complete: input.complete,
    solverStatus: input.status,
    optimalityDeclared: input.status === 'OPTIMAL',
    optimalityCertified: false,
    engagementCandidate: accepted && physicalValid && input.complete,
    checkedAt: input.checkedAt.toISOString(),
    inputFingerprint: fingerprint(input.input),
    resultFingerprint: solutionResultFingerprint(input.result),
    correlationId: input.input.correlationId,
    violations,
  }
}

export function expectedSetup(
  context: OriginalContext,
  setupKey: string | undefined,
  base: number,
  previousKey: string | null | undefined,
  sectionId: string,
): number | null {
  if (setupKey === undefined) return base
  if (previousKey !== null && previousKey !== undefined) {
    const rule = context.input.setupRules?.find(candidate =>
      candidate.sectionId === sectionId && candidate.fromSetupKey === previousKey && candidate.toSetupKey === setupKey,
    )
    if (rule) return rule.setupSeconds
    return previousKey === setupKey ? 0 : base
  }
  const possible = new Set([
    base,
    0,
    ...(context.input.setupRules ?? []).filter(rule => rule.sectionId === sectionId && rule.toSetupKey === setupKey).map(rule => rule.setupSeconds),
  ])
  return possible.size === 1 ? [...possible][0]! : null
}

export function normalizeWorkforce(value: unknown): unknown {
  if (!Array.isArray(value)) return value
  return value.map(group => {
    if (!isRecord(group)) return group
    return {
      ...group,
      intervals: Array.isArray(group.intervals)
        ? [...group.intervals].sort((a, b) => Number((a as Record<string, unknown>).start) - Number((b as Record<string, unknown>).start))
        : group.intervals,
    }
  }).sort((a, b) => String((a as Record<string, unknown>).poolId).localeCompare(String((b as Record<string, unknown>).poolId)))
}
