import type { SolutionVerification } from '@mespa/contracts'

// Cas sérialisé échangé avec le solveur isolé (solver/prototype, ADR 0006).
// Temps en secondes relatives à l'origine du cas ; aucune entrée ne devient
// une commande shell (le cas transite par un fichier temporaire).

export interface TravailCas {
  id: string
  duration: number
  priority?: number
  due?: number | null
  weight?: number
  release?: number
  workers?: number
}

export interface CasSolveur {
  caseId: string
  unit: 'second'
  horizon: number
  machineCount: number
  workforce?: { pool: string; capacity: number }
  jobs: TravailCas[]
  expected?: Record<string, unknown>
}

export interface Affectation {
  jobId: string
  machine: string
  start: number
  end: number
}

export interface TravailNonPlace {
  jobId: string
  reason: string
}

export interface ResultatSolveur {
  caseId: string
  solver: { name: string; version: string }
  status: 'OPTIMAL' | 'FEASIBLE' | 'INFEASIBLE' | 'UNKNOWN'
  assignments: Affectation[]
  unplaced: TravailNonPlace[]
  indicators: { weightedTardiness: number; makespan: number; placedJobs: number; unplacedJobs: number }
  parameters: Record<string, unknown>
  timing: { wallTimeSec: number; solveTimeSec: number }
  verified: boolean
}

export const FORMAT_INDUSTRIEL = 'mespa-industrial-v1' as const

export interface PhaseSeconds {
  setup: number
  startup: number
  run: number
  unallocated: number
}

export interface FenetreCas {
  start: number
  end: number
}

export interface SlotIndustriel {
  id: string
  resourceId: string
  windows: FenetreCas[]
  initialSetupKey: string | null
}

export interface PrecedenceCas {
  operationId: string
  minDelaySeconds: number
  maxDelaySeconds?: number
  completedEndSeconds?: number
}

export interface SegmentFixeCas {
  operationId: string
  orderId: string
  slotId: string
  resourceId: string
  start: number
  end: number
  phases?: PhaseSeconds
  setupKey?: string
  setupSeconds: number
}

export interface BesoinHumainCas {
  poolId: string
  setup: number
  startup: number
  run: number
}

export interface OperationIndustrielle {
  id: string
  orderId: string
  durationSeconds: number
  release: number
  due: number | null
  weight: number
  priorityClass?: string
  priorityClassRank?: number
  referenceSegments?: SegmentFixeCas[]
  hintSegments?: SegmentFixeCas[]
  hintPlaced?: boolean
  zones?: { frozenUntilSeconds: number; limitedUntilSeconds: number }
  interruptible: boolean
  eligibleSlotIds: string[]
  phases: PhaseSeconds
  predecessors: PrecedenceCas[]
  setupKey?: string
  started: boolean
  fixedRequired: boolean
  fixedSegments: SegmentFixeCas[]
  invalidReason?: { code: string; detail: string }
  workforceNeeds: BesoinHumainCas[]
}

export interface ReservationIndustrielle extends SegmentFixeCas {
  external: boolean
  baseSetupSeconds?: number
  workforceNeeds?: BesoinHumainCas[]
}

export interface RegleReglageCas {
  id: string
  sectionId: string
  fromSetupKey: string
  toSetupKey: string
  setupSeconds: number
}

export interface PlageEffectifCas {
  poolId: string
  start: number
  end: number
  headcount: number
}

export interface OrderIndustriel {
  id: string
  profileId: string | null
  profileVersion: number | null
  score: number
  weight: number
  startingRank: number
  priorityClass: string
  priorityClassRank: number
  criteria: Record<string, unknown>[]
  urgency: { declared: boolean; active: boolean; expired: boolean; weight: number }
  referenceStart?: number
  referenceEnd?: number
}

export interface CasIndustriel {
  format: typeof FORMAT_INDUSTRIEL
  caseId: string
  unit: 'second'
  horizon: number
  slots: SlotIndustriel[]
  operations: OperationIndustrielle[]
  reservations: ReservationIndustrielle[]
  setupRules: RegleReglageCas[]
  workforcePools: PlageEffectifCas[]
  parameters: {
    seed: number
    threads: number
    timeBudgetSeconds: number
    deterministicTimeBudget?: number
    hintsEnabled?: boolean
    objective: unknown
  }
  profile?: unknown
  orders?: OrderIndustriel[]
  referenceObjective?: Record<string, number>
  allowPartial: boolean
  engagementAllowed: boolean
  unsupportedConstraints: string[]
  expected?: Record<string, unknown>
}

export interface SegmentIndustriel {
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

export interface EtatOperationIndustrielle {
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

export interface RaisonIndustrielle {
  code: string
  detail: string
  params?: Record<string, string | number | boolean>
}

export interface WorkforceIntervalResult {
  start: number
  end: number
  demand: number
  committed: number
  available: number | null
  deficit: number | null
  binding: boolean
}

export interface WorkforceGroupResult {
  poolId: string
  peak: number
  intervals: WorkforceIntervalResult[]
}

export interface ObjectifIndustriel {
  name: string
  weight: number
  value: number | null
  referenceValue?: number
  class?: string
  level?: number
  pass?: number
  status: 'OPTIMAL' | 'FEASIBLE' | 'INFEASIBLE' | 'UNKNOWN'
  bound?: number
  optimalityGap?: number
}

export interface ExplicationOrderIndustrielle extends OrderIndustriel {
  optimizedRank?: number
  placed?: boolean
  firstStart?: number
  realEnd?: number
  referenceGapSeconds?: number
  tardinessSeconds?: number
  activeConstraint?: RaisonIndustrielle
  causeType?: 'verified' | 'hypothesis'
}

export interface StabilityIndustrielle {
  operationId: string
  orderId: string
  zone: 'gelee' | 'limitee' | 'libre'
  changed: boolean
  slotChanged: boolean
  shiftSeconds: number
  operationPenalty: number
  slotPenalty: number
  shiftPenalty: number
  totalPenalty: number
  referenceSlotId?: string
  proposedSlotId?: string
  referenceStart?: number
  referenceEnd?: number
  proposedStart?: number
  proposedEnd?: number
}

export interface ResultatIndustriel {
  format: typeof FORMAT_INDUSTRIEL
  caseId: string
  solver: { name: string; version: string }
  status: 'OPTIMAL' | 'FEASIBLE' | 'INFEASIBLE' | 'UNKNOWN'
  solutionKind: 'COMPLETE' | 'PARTIAL' | 'INFEASIBLE' | 'UNKNOWN'
  complete: boolean
  engageable: boolean
  verificationScope: 'supported-constraints' | 'original-snapshot'
  verification?: SolutionVerification
  segments: SegmentIndustriel[]
  reservations: SegmentIndustriel[]
  operationStates: EtatOperationIndustrielle[]
  unplaced: { operationId: string; reasons: RaisonIndustrielle[] }[]
  workforce: WorkforceGroupResult[]
  objective: ObjectifIndustriel[]
  levelReached: number
  orderExplanations: ExplicationOrderIndustrielle[]
  stability: StabilityIndustrielle[]
  indicators: {
    incompleteOrders: number
    weightedTardinessSeconds: number
    maxTardinessSeconds: number
    lateUrgentOrders: number
    limitedMoves: number
    absoluteShiftSeconds: number
    setupSeconds: number
    makespan: number
    placedOperations: number
    unplacedOperations: number
  }
  bound?: number
  optimalityGap?: number
  parameters: Record<string, unknown>
  unsupportedConstraints: string[]
  timing: { wallTimeSec: number; solveTimeSec: number }
  verified: boolean
}

export type StatutEntree = 'INPUT_REJECTED' | 'FAILED' | 'CANCELLED'

export interface SolverExecutionMetrics {
  wallTimeMs: number
  solverWallTimeMs: number | null
  userCpuMs: number | null
  systemCpuMs: number | null
  maxRssKb: number | null
  threads: number
  seed: number
  budgetSeconds: number
}

export type SortieAdaptateur<T = ResultatSolveur> = (
  | { ok: true; resultat: T }
  | { ok: false; statut: StatutEntree; detail: string; resultatBrut?: unknown; verification?: SolutionVerification }
) & { metrics?: SolverExecutionMetrics }

function entier(value: unknown, label: string, minimum = Number.MIN_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${label} entier sûr >= ${minimum} exigé`)
  }
  return value
}

function identifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} requis`)
  return value
}

function phases(value: unknown, label: string): PhaseSeconds {
  if (!value || typeof value !== 'object') throw new Error(`${label} requises`)
  const candidate = value as Record<string, unknown>
  const resultat = {
    setup: entier(candidate.setup, `${label}.setup`, 0),
    startup: entier(candidate.startup, `${label}.startup`, 0),
    run: entier(candidate.run, `${label}.run`, 0),
    unallocated: entier(candidate.unallocated, `${label}.unallocated`, 0),
  }
  return resultat
}

function phaseTotal(value: PhaseSeconds): number {
  return value.setup + value.startup + value.run + value.unallocated
}

function segmentFixe(value: unknown, label: string): SegmentFixeCas {
  if (!value || typeof value !== 'object') throw new Error(`${label} invalide`)
  const candidate = value as Record<string, unknown>
  const start = entier(candidate.start, `${label}.start`)
  const end = entier(candidate.end, `${label}.end`)
  if (end <= start) throw new Error(`${label} de durée nulle`)
  return {
    operationId: identifier(candidate.operationId, `${label}.operationId`),
    orderId: identifier(candidate.orderId, `${label}.orderId`),
    slotId: identifier(candidate.slotId, `${label}.slotId`),
    resourceId: identifier(candidate.resourceId, `${label}.resourceId`),
    start,
    end,
    setupKey: candidate.setupKey === undefined ? undefined : identifier(candidate.setupKey, `${label}.setupKey`),
    phases: candidate.phases === undefined || candidate.phases === null ? undefined : phases(candidate.phases, `${label}.phases`),
    setupSeconds: entier(candidate.setupSeconds, `${label}.setupSeconds`, 0),
  }
}

function validerBesoins(besoins: BesoinHumainCas[], label: string): void {
  const pools = new Set<string>()
  for (const besoin of besoins) {
    identifier(besoin.poolId, `groupe de ${label}`)
    if (pools.has(besoin.poolId)) throw new Error(`groupe dupliqué ${besoin.poolId} pour ${label}`)
    pools.add(besoin.poolId)
    entier(besoin.setup, `besoin setup de ${label}`, 0)
    entier(besoin.startup, `besoin startup de ${label}`, 0)
    entier(besoin.run, `besoin run de ${label}`, 0)
  }
}

function validerPhasesFixes(segments: SegmentFixeCas[], besoins: BesoinHumainCas[], label: string): void {
  const besoinPositif = besoins.some(besoin => besoin.setup + besoin.startup + besoin.run > 0)
  for (const segment of segments) {
    if ((besoinPositif && !segment.phases) || (segment.phases && (
      phaseTotal(segment.phases) !== segment.end - segment.start || segment.phases.setup !== segment.setupSeconds
    ))) {
      throw new Error(`répartition de phases absente ou incohérente pour ${label}`)
    }
  }
}

function chargerIndustriel(json: unknown): CasIndustriel {
  if (!json || typeof json !== 'object') throw new Error('cas industriel invalide')
  const cas = json as CasIndustriel
  if (cas.format !== FORMAT_INDUSTRIEL) throw new Error(`format industriel inattendu : ${String(cas.format)}`)
  identifier(cas.caseId, 'caseId')
  if (cas.unit !== 'second') throw new Error("le cas exige unit: 'second'")
  entier(cas.horizon, 'horizon', 1)
  if (!Array.isArray(cas.slots) || !Array.isArray(cas.operations) || !Array.isArray(cas.reservations)) {
    throw new Error('slots, operations et reservations requis')
  }
  const slots = new Map<string, SlotIndustriel>()
  for (const [index, slot] of cas.slots.entries()) {
    identifier(slot.id, `slots[${index}].id`)
    identifier(slot.resourceId, `slots[${index}].resourceId`)
    if (slots.has(slot.id)) throw new Error(`slot dupliqué ${slot.id}`)
    if (slot.initialSetupKey !== null && typeof slot.initialSetupKey !== 'string') {
      throw new Error(`état initial invalide pour ${slot.id}`)
    }
    if (!Array.isArray(slot.windows)) throw new Error(`fenêtres requises pour ${slot.id}`)
    let previousEnd = Number.NEGATIVE_INFINITY
    for (const window of slot.windows) {
      entier(window.start, `fenêtre ${slot.id}.start`)
      entier(window.end, `fenêtre ${slot.id}.end`)
      if (window.end <= window.start || window.start < previousEnd) {
        throw new Error(`fenêtres non triées ou chevauchantes pour ${slot.id}`)
      }
      previousEnd = window.end
    }
    slots.set(slot.id, slot)
  }
  const operations = new Map<string, OperationIndustrielle>()
  for (const [index, operation] of cas.operations.entries()) {
    const label = `operations[${index}]`
    identifier(operation.id, `${label}.id`)
    identifier(operation.orderId, `${label}.orderId`)
    if (operations.has(operation.id)) throw new Error(`opération dupliquée ${operation.id}`)
    const phase = phases(operation.phases, `${label}.phases`)
    const total = phase.setup + phase.startup + phase.run + phase.unallocated
    if (!Number.isSafeInteger(total) || total <= 0) throw new Error(`durée positive requise pour ${operation.id}`)
    if (entier(operation.durationSeconds, `${label}.durationSeconds`, 1) !== total) {
      throw new Error(`durée incohérente avec les phases pour ${operation.id}`)
    }
    entier(operation.release, `${label}.release`, 0)
    if (operation.due !== null) entier(operation.due, `${label}.due`)
    entier(operation.weight, `poids de ${operation.id}`, 1)
    if (operation.weight > 1_000_000) throw new Error(`poids borné requis pour ${operation.id}`)
    if (operation.priorityClass !== undefined) identifier(operation.priorityClass, `classe de ${operation.id}`)
    if (operation.priorityClassRank !== undefined) entier(operation.priorityClassRank, `rang de classe de ${operation.id}`, 0)
    if (operation.zones !== undefined) {
      entier(operation.zones.frozenUntilSeconds, `gel de ${operation.id}`, 0)
      entier(operation.zones.limitedUntilSeconds, `zone limitée de ${operation.id}`, 1)
      if (operation.zones.limitedUntilSeconds <= operation.zones.frozenUntilSeconds) {
        throw new Error(`bornes de stabilité non ordonnées pour ${operation.id}`)
      }
    }
    if (typeof operation.interruptible !== 'boolean' || typeof operation.started !== 'boolean' || typeof operation.fixedRequired !== 'boolean') {
      throw new Error(`drapeaux invalides pour ${operation.id}`)
    }
    if (operation.hintPlaced !== undefined && typeof operation.hintPlaced !== 'boolean') {
      throw new Error(`hintPlaced booléen requis pour ${operation.id}`)
    }
    if (operation.hintPlaced === false && (operation.hintSegments?.length ?? 0) > 0) {
      throw new Error(`amorce placée et non placée contradictoire pour ${operation.id}`)
    }
    if (!Array.isArray(operation.eligibleSlotIds) || operation.eligibleSlotIds.length === 0) {
      throw new Error(`slots éligibles requis pour ${operation.id}`)
    }
    if (new Set(operation.eligibleSlotIds).size !== operation.eligibleSlotIds.length) {
      throw new Error(`slots éligibles dupliqués pour ${operation.id}`)
    }
    for (const slotId of operation.eligibleSlotIds) {
      if (!slots.has(slotId)) throw new Error(`slot ${slotId} absent pour ${operation.id}`)
    }
    if (!Array.isArray(operation.predecessors) || !Array.isArray(operation.fixedSegments) || !Array.isArray(operation.workforceNeeds)) {
      throw new Error(`prédécesseurs, segments fixes et besoins humains requis pour ${operation.id}`)
    }
    for (const predecessor of operation.predecessors) {
      identifier(predecessor.operationId, `prédécesseur de ${operation.id}`)
      entier(predecessor.minDelaySeconds, `délai minimal de ${operation.id}`, 0)
      if (predecessor.maxDelaySeconds !== undefined) {
        entier(predecessor.maxDelaySeconds, `délai maximal de ${operation.id}`, 0)
        if (predecessor.maxDelaySeconds < predecessor.minDelaySeconds) throw new Error(`délais incohérents pour ${operation.id}`)
      }
      if (predecessor.completedEndSeconds !== undefined) entier(predecessor.completedEndSeconds, `borne de ${operation.id}`)
    }
    for (const segment of operation.fixedSegments) {
      segmentFixe(segment, `segment fixe de ${operation.id}`)
      if (segment.operationId !== operation.id || segment.orderId !== operation.orderId || !operation.eligibleSlotIds.includes(segment.slotId)) {
        throw new Error(`segment fixe incohérent pour ${operation.id}`)
      }
      const slot = slots.get(segment.slotId)!
      if (slot.resourceId !== segment.resourceId || segment.end > cas.horizon) {
        throw new Error(`segment fixe hors ressource ou horizon pour ${operation.id}`)
      }
    }
    for (const segment of operation.referenceSegments ?? []) {
      segmentFixe(segment, `segment de référence de ${operation.id}`)
      const slot = slots.get(segment.slotId)
      if (segment.operationId !== operation.id || segment.orderId !== operation.orderId || !slot || slot.resourceId !== segment.resourceId || !operation.eligibleSlotIds.includes(segment.slotId) || segment.end > cas.horizon) {
        throw new Error(`segment de référence incohérent pour ${operation.id}`)
      }
    }
    for (const segment of operation.hintSegments ?? []) {
      segmentFixe(segment, `segment d’amorce de ${operation.id}`)
      const slot = slots.get(segment.slotId)
      if (segment.operationId !== operation.id || segment.orderId !== operation.orderId || !slot || slot.resourceId !== segment.resourceId || !operation.eligibleSlotIds.includes(segment.slotId) || segment.end > cas.horizon) {
        throw new Error(`segment d’amorce incohérent pour ${operation.id}`)
      }
    }
    validerBesoins(operation.workforceNeeds, operation.id)
    validerPhasesFixes(operation.fixedSegments, operation.workforceNeeds, operation.id)
    validerPhasesFixes(operation.referenceSegments ?? [], operation.workforceNeeds, operation.id)
    validerPhasesFixes(operation.hintSegments ?? [], operation.workforceNeeds, operation.id)
    operations.set(operation.id, operation)
  }
  const operationsByOrder = new Map<string, OperationIndustrielle[]>()
  for (const operation of operations.values()) {
    const group = operationsByOrder.get(operation.orderId) ?? []
    group.push(operation)
    operationsByOrder.set(operation.orderId, group)
  }
  for (const [orderId, group] of operationsByOrder) {
    const first = group[0]!
    if (group.some(operation => operation.due !== first.due || operation.weight !== first.weight || operation.priorityClass !== first.priorityClass)) {
      throw new Error(`critères incohérents entre opérations de ${orderId}`)
    }
  }
  const visiter = (operationId: string, pile: Set<string>, termines: Set<string>): void => {
    if (termines.has(operationId)) return
    if (pile.has(operationId)) throw new Error(`cycle de précédence détecté sur ${operationId}`)
    const operation = operations.get(operationId)
    if (!operation) return
    pile.add(operationId)
    for (const predecessor of operation.predecessors) visiter(predecessor.operationId, pile, termines)
    pile.delete(operationId)
    termines.add(operationId)
  }
  const termines = new Set<string>()
  for (const operationId of operations.keys()) visiter(operationId, new Set(), termines)
  for (const [index, reservation] of cas.reservations.entries()) {
    segmentFixe(reservation, `reservations[${index}]`)
    const slot = slots.get(reservation.slotId)
    if (!slot || slot.resourceId !== reservation.resourceId || reservation.end > cas.horizon) {
      throw new Error(`réservation ${index} hors ressource ou horizon`)
    }
    if (typeof reservation.external !== 'boolean') throw new Error(`origine de réservation invalide pour ${reservation.operationId}`)
    entier(reservation.baseSetupSeconds ?? reservation.setupSeconds, `reservations[${index}].baseSetupSeconds`, 0)
    validerBesoins(reservation.workforceNeeds ?? [], `réservation ${reservation.operationId}`)
    validerPhasesFixes([reservation], reservation.workforceNeeds ?? [], `réservation ${reservation.operationId}`)
  }
  if (!Array.isArray(cas.setupRules)) throw new Error('setupRules requis')
  for (const rule of cas.setupRules) {
    identifier(rule.id, 'setupRule.id')
    identifier(rule.sectionId, 'setupRule.sectionId')
    identifier(rule.fromSetupKey, 'setupRule.fromSetupKey')
    identifier(rule.toSetupKey, 'setupRule.toSetupKey')
    entier(rule.setupSeconds, 'setupRule.setupSeconds', 0)
  }
  if (!Array.isArray(cas.workforcePools)) throw new Error('workforcePools requis')
  const pools = new Map<string, PlageEffectifCas[]>()
  for (const plage of cas.workforcePools) {
    identifier(plage.poolId, 'workforcePool.poolId')
    entier(plage.start, 'workforcePool.start')
    entier(plage.end, 'workforcePool.end')
    entier(plage.headcount, 'workforcePool.headcount', 0)
    if (plage.end <= plage.start) throw new Error(`plage d'effectif invalide pour ${plage.poolId}`)
    const windows = pools.get(plage.poolId) ?? []
    windows.push(plage)
    pools.set(plage.poolId, windows)
  }
  for (const [poolId, windows] of pools) {
    windows.sort((a, b) => a.start - b.start || a.end - b.end)
    for (let index = 1; index < windows.length; index += 1) {
      if (windows[index]!.start < windows[index - 1]!.end) throw new Error(`chevauchement ambigu des plages d'effectif pour ${poolId}`)
    }
  }
  entier(cas.parameters?.seed, 'parameters.seed', 0)
  entier(cas.parameters?.threads, 'parameters.threads', 1)
  entier(cas.parameters?.timeBudgetSeconds, 'parameters.timeBudgetSeconds', 1)
  if (cas.parameters.deterministicTimeBudget !== undefined && (typeof cas.parameters.deterministicTimeBudget !== 'number' || !Number.isFinite(cas.parameters.deterministicTimeBudget) || cas.parameters.deterministicTimeBudget <= 0 || cas.parameters.deterministicTimeBudget > 3600)) {
    throw new Error('parameters.deterministicTimeBudget invalide')
  }
  if (cas.parameters.hintsEnabled !== undefined && typeof cas.parameters.hintsEnabled !== 'boolean') {
    throw new Error('parameters.hintsEnabled booléen requis')
  }
  const objective = cas.parameters.objective as { levels?: unknown } | undefined
  if (objective?.levels !== undefined) {
    if (!Array.isArray(objective.levels) || objective.levels.length > 5) throw new Error('niveaux d’objectif invalides')
    const names = new Set<string>()
    for (const level of objective.levels) {
      if (!level || typeof level !== 'object') throw new Error('niveau d’objectif invalide')
      const candidate = level as { name?: unknown; weight?: unknown }
      if (typeof candidate.name !== 'string' || !['incompleteOrders', 'weightedTardiness', 'limitedMoves', 'setupCost', 'makespan'].includes(candidate.name) || names.has(candidate.name)) {
        throw new Error('objectifs dupliqués ou inconnus')
      }
      names.add(candidate.name)
      entier(candidate.weight, `poids de ${candidate.name}`, 1)
      if ((candidate.weight as number) > 1000) throw new Error('poids d’objectif borné requis')
    }
  }
  if (cas.orders !== undefined) {
    if (!Array.isArray(cas.orders)) throw new Error('orders invalide')
    const orderIds = new Set<string>()
    for (const order of cas.orders) {
      identifier(order.id, 'orders.id')
      if (orderIds.has(order.id)) throw new Error(`OF dupliqué ${order.id}`)
      orderIds.add(order.id)
      entier(order.score, `score de ${order.id}`, 0)
      entier(order.weight, `poids de ${order.id}`, 1)
      entier(order.startingRank, `rang de ${order.id}`, 1)
      identifier(order.priorityClass, `classe de ${order.id}`)
      entier(order.priorityClassRank, `rang de classe de ${order.id}`, 0)
      if (!Array.isArray(order.criteria) || !order.urgency || typeof order.urgency.active !== 'boolean' || typeof order.urgency.expired !== 'boolean') {
        throw new Error(`explications incomplètes pour ${order.id}`)
      }
    }
  }
  if (typeof cas.allowPartial !== 'boolean' || typeof cas.engagementAllowed !== 'boolean') {
    throw new Error('allowPartial et engagementAllowed explicites requis')
  }
  if (!Array.isArray(cas.unsupportedConstraints) || cas.unsupportedConstraints.some(code => typeof code !== 'string' || !code)) {
    throw new Error('unsupportedConstraints explicite requis')
  }
  const unsupported = new Set(cas.unsupportedConstraints)
  if (cas.operations.some(operation => operation.phases.unallocated > 0)) unsupported.add('remaining-phase-allocation')
  return { ...cas, unsupportedConstraints: [...unsupported].sort() }
}

export function chargerCas(json: CasIndustriel): CasIndustriel
export function chargerCas(json: CasSolveur): CasSolveur
export function chargerCas(json: unknown): CasSolveur | CasIndustriel
export function chargerCas(json: unknown): CasSolveur | CasIndustriel {
  if (json && typeof json === 'object' && 'format' in json) return chargerIndustriel(json)
  const cas = json as CasSolveur
  if (!cas || cas.unit !== 'second') throw new Error("le cas exige unit: 'second'")
  if (!Number.isInteger(cas.horizon) || cas.horizon <= 0) throw new Error('horizon entier positif exigé')
  if (!Number.isInteger(cas.machineCount) || cas.machineCount < 1) throw new Error('machineCount >= 1 exigé')
  if (!Array.isArray(cas.jobs)) throw new Error('jobs requis')
  for (const job of cas.jobs) {
    if (!job.id || !Number.isInteger(job.duration) || job.duration <= 0) {
      throw new Error(`travail invalide : ${JSON.stringify(job)}`)
    }
    if ((job.release ?? 0) + job.duration > cas.horizon) {
      throw new Error(`travail ${job.id} hors horizon (${(job.release ?? 0) + job.duration} > ${cas.horizon})`)
    }
  }
  return cas
}
