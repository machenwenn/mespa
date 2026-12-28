import {
  DEFAULT_OBJECTIVE_LEVELS,
  DEFAULT_PRIORITY_CRITERIA,
  type SimulationInput,
} from '../src/index.js'

export const VER02 = {
  section: '33333333-3333-4333-8333-333333333333',
  profile: '44444444-4444-4444-8444-444444444444',
  order1: '11111111-1111-4111-8111-111111111111',
  order2: '22222222-2222-4222-8222-222222222222',
  orderX: '55555555-5555-4555-8555-555555555555',
  operationA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  operationC: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  operationB: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  operationLock: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  operationX: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  resource1: '99999999-9999-4999-8999-999999999991',
  resource2: '99999999-9999-4999-8999-999999999992',
  slot2: '44444444-4444-4444-8444-444444444441',
  slot1: '44444444-4444-4444-8444-444444444442',
  pool: '88888888-8888-4888-8888-888888888888',
  lock: '66666666-6666-4666-8666-666666666666',
  input: '77777777-7777-4777-8777-777777777777',
  correlation: '88888888-8888-4888-8888-888888888889',
  planVersion: '99999999-9999-4999-8999-999999999993',
  author: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab',
} as const

export const VER02_REF = '2027-01-11T08:00:00Z'
export const VER02_HORIZON = 20_000

export function ver02Iso(seconds: number): string {
  return new Date(Date.parse(VER02_REF) + seconds * 1000).toISOString()
}

export interface Ver02Phase {
  setup: number
  startup: number
  run: number
  unallocated: number
}

export interface Ver02Segment {
  index: number
  operationId: string
  orderId: string
  slotId: string
  resourceId: string
  start: number
  end: number
  phases: Ver02Phase | null
  fixed: boolean
}

export interface Ver02State {
  operationId: string
  orderId: string
  placed: boolean
  slotId?: string
  firstStart?: number
  realEnd?: number
  setupSeconds: number
  durationSeconds: number
  phases: Ver02Phase
}

export interface Ver02Objective {
  name: string
  weight: number
  value: number | null
  referenceValue?: number
  class?: string
  level?: number
  pass?: number
  status: string
  bound?: number
  optimalityGap?: number
}

export interface Ver02Result {
  format: string
  caseId: string
  solver: { name: string; version: string }
  status: string
  solutionKind: string
  complete: boolean
  engageable: boolean
  verificationScope: string
  verified: boolean
  segments: Ver02Segment[]
  reservations: Ver02Segment[]
  operationStates: Ver02State[]
  unplaced: { operationId: string; reasons: { code: string; detail: string; params?: Record<string, string | number | boolean> }[] }[]
  workforce: {
    poolId: string
    peak: number
    intervals: {
      start: number
      end: number
      demand: number
      committed: number
      available: number | null
      deficit: number | null
      binding: boolean
    }[]
  }[]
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
  objective: Ver02Objective[]
  levelReached: number
  orderExplanations: Record<string, unknown>[]
  stability: Record<string, unknown>[]
  unsupportedConstraints: string[]
  parameters: Record<string, unknown>
  bound?: number
  optimalityGap?: number
  timing: { wallTimeSec: number; solveTimeSec: number }
  verification?: unknown
  [key: string]: unknown
}

const phase = (setup: number, startup: number, run: number): Ver02Phase => ({ setup, startup, run, unallocated: 0 })

export function createVer02Input(sectionId: string = VER02.section): SimulationInput {
  const priorities = DEFAULT_PRIORITY_CRITERIA.map(criterion => ({
    ...criterion,
    weight: 0,
    enabled: criterion.rank <= 2,
  }))
  const activeSegments: NonNullable<SimulationInput['activeSegments']> = [
    {
      operationId: VER02.operationX,
      orderId: VER02.orderX,
      sectionId,
      slotId: VER02.slot1,
      startAt: ver02Iso(7_200),
      endAt: ver02Iso(10_800),
      phases: phase(0, 0, 3_600),
    },
    {
      operationId: VER02.operationLock,
      orderId: VER02.order2,
      sectionId,
      slotId: VER02.slot2,
      startAt: ver02Iso(10_801),
      endAt: ver02Iso(14_401),
      phases: phase(0, 0, 3_600),
    },
  ]
  return {
    schemaVersion: 1,
    snapshotVersion: 2,
    inputId: VER02.input,
    correlationId: VER02.correlation,
    referenceDate: VER02_REF,
    timezone: 'UTC',
    horizonSeconds: VER02_HORIZON,
    sourceRevision: { planVersion: 1, planVersionId: VER02.planVersion },
    selection: [VER02.order1, VER02.order2],
    sections: [{
      id: sectionId,
      code: 'MICRO-VER-02',
      profileId: VER02.profile,
      profileVersion: 7,
      priorities,
      zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
    }],
    workOrders: [
      {
        id: VER02.order1,
        sectionId,
        state: 'RELEASED',
        quantity: 10,
        unit: 'piece',
        dueDate: ver02Iso(10_801),
        createdAt: VER02_REF,
        selected: true,
        snapshotId: '77777777-7777-4777-8777-777777777771',
        routingId: '88888888-8888-4888-8888-888888888881',
        routingVersion: 1,
        releasedAt: VER02_REF,
      },
      {
        id: VER02.order2,
        sectionId,
        state: 'RELEASED',
        quantity: 10,
        unit: 'piece',
        dueDate: ver02Iso(14_401),
        createdAt: VER02_REF,
        selected: true,
        snapshotId: '77777777-7777-4777-8777-777777777772',
        routingId: '88888888-8888-4888-8888-888888888882',
        routingVersion: 1,
        releasedAt: VER02_REF,
      },
      {
        id: VER02.orderX,
        sectionId,
        state: 'RELEASED',
        quantity: 10,
        unit: 'piece',
        createdAt: VER02_REF,
        selected: false,
        snapshotId: '77777777-7777-4777-8777-777777777773',
        routingId: '88888888-8888-4888-8888-888888888883',
        routingVersion: 1,
        releasedAt: VER02_REF,
      },
    ],
    operations: [
      {
        id: VER02.operationA,
        orderId: VER02.order1,
        label: 'Réglage puis marche A',
        phaseDurations: { setup: 600, startup: 0, run: 3_000 },
        quantityReference: 10,
        quantityReferenceUnit: 'piece',
        rawTimeSeconds: 3_000,
        efficiencyRatio: 1,
        interruptible: false,
        earliestStart: VER02_REF,
        eligibleSlotIds: [VER02.slot1],
        workforceNeeds: [{ poolId: VER02.pool, setup: 1, startup: 0, run: 1 }],
        started: false,
        predecessors: [],
        minDelaySeconds: 0,
      },
      {
        id: VER02.operationC,
        orderId: VER02.order1,
        label: 'Seconde phase C',
        phaseDurations: { setup: 0, startup: 0, run: 1 },
        quantityReference: 10,
        quantityReferenceUnit: 'piece',
        rawTimeSeconds: 1,
        efficiencyRatio: 1,
        interruptible: false,
        earliestStart: VER02_REF,
        eligibleSlotIds: [VER02.slot1],
        workforceNeeds: [],
        started: false,
        predecessors: [{ operationId: VER02.operationA, minDelaySeconds: 0, maxDelaySeconds: VER02_HORIZON }],
        minDelaySeconds: 0,
      },
      {
        id: VER02.operationB,
        orderId: VER02.order1,
        label: 'Démarrage puis marche B',
        phaseDurations: { setup: 0, startup: 600, run: 3_000 },
        quantityReference: 10,
        quantityReferenceUnit: 'piece',
        rawTimeSeconds: 3_000,
        efficiencyRatio: 1,
        interruptible: false,
        earliestStart: VER02_REF,
        eligibleSlotIds: [VER02.slot1, VER02.slot2],
        workforceNeeds: [{ poolId: VER02.pool, setup: 0, startup: 2, run: 2 }],
        started: false,
        predecessors: [
          { operationId: VER02.operationA, minDelaySeconds: 0, maxDelaySeconds: VER02_HORIZON },
          { operationId: VER02.operationC, minDelaySeconds: 3_600, maxDelaySeconds: VER02_HORIZON },
        ],
        minDelaySeconds: 0,
      },
      {
        id: VER02.operationLock,
        orderId: VER02.order2,
        label: 'Marche verrouillée',
        phaseDurations: { setup: 0, startup: 0, run: 3_600 },
        quantityReference: 10,
        quantityReferenceUnit: 'piece',
        rawTimeSeconds: 3_600,
        efficiencyRatio: 1,
        interruptible: false,
        earliestStart: VER02_REF,
        eligibleSlotIds: [VER02.slot2],
        workforceNeeds: [{ poolId: VER02.pool, setup: 0, startup: 0, run: 1 }],
        started: false,
        predecessors: [],
        minDelaySeconds: 0,
      },
      {
        id: VER02.operationX,
        orderId: VER02.orderX,
        label: 'Travail hors sélection',
        phaseDurations: { setup: 0, startup: 0, run: 3_600 },
        quantityReference: 10,
        quantityReferenceUnit: 'piece',
        rawTimeSeconds: 3_600,
        efficiencyRatio: 1,
        interruptible: false,
        earliestStart: VER02_REF,
        eligibleSlotIds: [VER02.slot1],
        workforceNeeds: [],
        started: false,
        predecessors: [],
        minDelaySeconds: 0,
      },
    ],
    resources: [
      {
        id: VER02.resource1,
        sectionId,
        code: 'M-VER-1',
        slots: [{
          id: VER02.slot1,
          label: 'Slot VER 1',
          initialSetupKey: null,
          windows: [{ from: VER02_REF, to: ver02Iso(VER02_HORIZON) }],
        }],
      },
      {
        id: VER02.resource2,
        sectionId,
        code: 'M-VER-2',
        slots: [{
          id: VER02.slot2,
          label: 'Slot VER 2',
          initialSetupKey: null,
          windows: [
            { from: VER02_REF, to: ver02Iso(19_000) },
            { from: ver02Iso(19_001), to: ver02Iso(VER02_HORIZON) },
          ],
        }],
      },
    ],
    calendars: [],
    workforcePools: [{
      id: VER02.pool,
      sectionId,
      code: 'EQUIPE-VER-02',
      windows: [{ from: VER02_REF, to: ver02Iso(VER02_HORIZON), headcount: 2 }],
    }],
    locks: [{
      id: VER02.lock,
      operationId: VER02.operationLock,
      slotId: VER02.slot2,
      startAt: ver02Iso(10_801),
      endAt: ver02Iso(14_401),
      reason: 'Verrou MICRO VER-02',
      authorId: VER02.author,
      createdAt: VER02_REF,
      planVersion: 1,
    }],
    planVersions: [{ id: VER02.planVersion, version: 1, segments: activeSegments }],
    activeSegments,
    externalCommitments: [],
    externalBounds: [],
    setupRules: [],
    diagnostics: [],
    scenarioDiff: { baseBusinessFingerprint: '0'.repeat(64), changes: [] },
    parameters: {
      seed: 42,
      threads: 1,
      timeBudgetSeconds: 10,
      objective: { levels: DEFAULT_OBJECTIVE_LEVELS.map(level => ({ ...level })) },
      hypotheses: [],
    },
    engine: {
      solver: 'cpsat',
      model: 'mespa-industrial-v1',
      profile: 'VER-02',
      chargeRule: 'CHG-02-rationnel-v1',
    },
  }
}

function segment(
  index: number,
  operationId: string,
  orderId: string,
  slotId: string,
  resourceId: string,
  start: number,
  end: number,
  phases: Ver02Phase,
  fixed = false,
): Ver02Segment {
  return { index, operationId, orderId, slotId, resourceId, start, end, phases, fixed }
}

function state(
  operationId: string,
  orderId: string,
  slotId: string,
  firstStart: number,
  realEnd: number,
  setupSeconds: number,
  phases: Ver02Phase,
): Ver02State {
  return {
    operationId,
    orderId,
    placed: true,
    slotId,
    firstStart,
    realEnd,
    setupSeconds,
    durationSeconds: realEnd - firstStart,
    phases,
  }
}

function criterion(code: string, rank: number, rawValue: number | null, normalizedValue: number, active: boolean) {
  const enabled = rank <= 2
  return {
    code,
    rank,
    enabled,
    weight: 0,
    rawValue,
    unit: ['started', 'locked', 'urgency'].includes(code) ? 'boolean' : 'seconds',
    normalizedValue,
    coefficient: 0,
    contribution: 0,
    active,
    missing: rawValue === null,
  }
}

function orderExplanation(input: SimulationInput, orderId: string, startingRank: number, optimizedRank: number, start: number, end: number) {
  const section = input.sections[0]!
  const locked = orderId === VER02.order2
  const due = orderId === VER02.order1 ? 10_801 : 14_401
  const dueNormalized = Math.min(100, Math.max(0, 100 - Math.floor(due / input.horizonSeconds * 100)))
  return {
    id: orderId,
    profileId: section.profileId,
    profileVersion: section.profileVersion,
    score: 0,
    weight: 1,
    startingRank,
    optimizedRank,
    priorityClass: 'standard',
    priorityClassRank: 99,
    criteria: [
      criterion('started', 1, 1, 0, true),
      criterion('locked', 2, locked ? 0 : 1, locked ? 100 : 0, true),
      criterion('urgency', 3, 1, 0, false),
      criterion('latenessRisk', 4, 0, 75, true),
      criterion('dueDate', 5, due, dueNormalized, true),
      criterion('seniority', 6, 0, 0, true),
    ],
    urgency: { declared: false, active: false, expired: false, weight: 1 },
    placed: true,
    firstStart: start,
    realEnd: end,
    referenceStart: start,
    referenceEnd: end,
    referenceGapSeconds: 0,
    tardinessSeconds: 0,
  }
}

export function createVer02Result(input: SimulationInput): Ver02Result {
  const phasesA = phase(600, 0, 3_000)
  const phasesC = phase(0, 0, 1)
  const phasesB = phase(0, 600, 3_000)
  const phasesLock = phase(0, 0, 3_600)
  const phasesX = phase(0, 0, 3_600)
  const objectiveNames = ['incompleteOrders', 'weightedTardiness', 'limitedMoves', 'setupCost', 'makespan']
  const objectiveValues = [0, 0, 0, 600, 14_401]
  return {
    format: 'mespa-industrial-v1',
    caseId: input.inputId,
    solver: { name: 'ortools-cpsat', version: '9.15.6755' },
    status: 'OPTIMAL',
    solutionKind: 'COMPLETE',
    complete: true,
    engageable: false,
    verificationScope: 'supported-constraints',
    verified: true,
    segments: [
      segment(0, VER02.operationA, VER02.order1, VER02.slot1, VER02.resource1, 0, 3_600, phasesA),
      segment(1, VER02.operationC, VER02.order1, VER02.slot1, VER02.resource1, 3_600, 3_601, phasesC),
      segment(2, VER02.operationB, VER02.order1, VER02.slot2, VER02.resource2, 7_201, 10_801, phasesB),
      segment(3, VER02.operationLock, VER02.order2, VER02.slot2, VER02.resource2, 10_801, 14_401, phasesLock, true),
    ],
    reservations: [
      segment(0, VER02.operationX, VER02.orderX, VER02.slot1, VER02.resource1, 7_200, 10_800, phasesX, true),
    ],
    operationStates: [
      state(VER02.operationA, VER02.order1, VER02.slot1, 0, 3_600, 600, phasesA),
      state(VER02.operationC, VER02.order1, VER02.slot1, 3_600, 3_601, 0, phasesC),
      state(VER02.operationB, VER02.order1, VER02.slot2, 7_201, 10_801, 0, phasesB),
      state(VER02.operationLock, VER02.order2, VER02.slot2, 10_801, 14_401, 0, phasesLock),
    ],
    unplaced: [],
    workforce: [{
      poolId: VER02.pool,
      peak: 2,
      intervals: [
        { start: 0, end: 600, demand: 1, committed: 0, available: 2, deficit: 0, binding: false },
        { start: 600, end: 3_600, demand: 1, committed: 0, available: 2, deficit: 0, binding: false },
        { start: 7_201, end: 7_801, demand: 2, committed: 0, available: 2, deficit: 0, binding: true },
        { start: 7_801, end: 10_801, demand: 2, committed: 0, available: 2, deficit: 0, binding: true },
        { start: 10_801, end: 14_401, demand: 1, committed: 1, available: 2, deficit: 0, binding: false },
      ],
    }],
    indicators: {
      incompleteOrders: 0,
      weightedTardinessSeconds: 0,
      maxTardinessSeconds: 0,
      lateUrgentOrders: 0,
      limitedMoves: 0,
      absoluteShiftSeconds: 0,
      setupSeconds: 600,
      makespan: 14_401,
      placedOperations: 4,
      unplacedOperations: 0,
    },
    objective: objectiveNames.map((name, index) => ({
      name,
      weight: 1,
      value: objectiveValues[index]!,
      referenceValue: objectiveValues[index]!,
      class: name === 'incompleteOrders' ? 'standard' : undefined,
      level: index + 1,
      pass: index + 1,
      status: 'OPTIMAL',
      bound: objectiveValues[index]!,
      optimalityGap: 0,
    })),
    levelReached: 5,
    orderExplanations: [
      orderExplanation(input, VER02.order2, 1, 2, 10_801, 14_401),
      orderExplanation(input, VER02.order1, 2, 1, 0, 10_801),
    ],
    stability: [{
      operationId: VER02.operationLock,
      orderId: VER02.order2,
      zone: 'libre',
      changed: false,
      slotChanged: false,
      shiftSeconds: 0,
      operationPenalty: 0,
      slotPenalty: 0,
      shiftPenalty: 0,
      totalPenalty: 0,
      referenceSlotId: VER02.slot2,
      proposedSlotId: VER02.slot2,
      referenceStart: 10_801,
      referenceEnd: 14_401,
      proposedStart: 10_801,
      proposedEnd: 14_401,
    }],
    unsupportedConstraints: [],
    parameters: {
      seed: 42,
      threads: 1,
      timeLimitSec: 10,
      allowPartial: true,
      model: 'mespa-industrial-v1',
      objective: objectiveNames,
      profile: {
        sections: input.sections,
        engine: input.engine,
        sourceRevision: input.sourceRevision,
      },
    },
    bound: 14_401,
    optimalityGap: 0,
    timing: { wallTimeSec: 0.01, solveTimeSec: 0.01 },
  }
}

export function createVer02PartialResult(input: SimulationInput): Ver02Result {
  const result = createVer02Result(input)
  const reason = {
    code: 'RESOURCE_CAPACITY',
    detail: "aucun créneau global faisable dans l'optimum partiel",
    params: { orderId: VER02.order1 },
  }
  result.segments = result.segments.filter(segment => segment.operationId !== VER02.operationB)
  result.segments.forEach((segment, index) => { segment.index = index })
  const state = result.operationStates.find(candidate => candidate.operationId === VER02.operationB)!
  state.placed = false
  delete state.slotId
  delete state.firstStart
  delete state.realEnd
  result.unplaced = [{ operationId: VER02.operationB, reasons: [reason] }]
  result.workforce[0]!.intervals = result.workforce[0]!.intervals.filter(interval =>
    interval.start < 7_201 || interval.end > 10_801,
  )
  result.workforce[0]!.peak = 1
  result.indicators = {
    ...result.indicators,
    incompleteOrders: 1,
    weightedTardinessSeconds: 9_199,
    maxTardinessSeconds: 9_199,
    placedOperations: 3,
    unplacedOperations: 1,
  }
  result.solutionKind = 'PARTIAL'
  result.complete = false
  result.engageable = false
  result.verificationScope = 'original-snapshot'
  const explanation = result.orderExplanations.find(candidate => candidate.id === VER02.order1)!
  explanation.placed = false
  delete explanation.realEnd
  delete explanation.referenceGapSeconds
  explanation.tardinessSeconds = 9_199
  explanation.activeConstraint = reason
  explanation.causeType = 'verified'
  explanation.optimizedRank = 2
  const completeExplanation = result.orderExplanations.find(candidate => candidate.id === VER02.order2)!
  completeExplanation.optimizedRank = 1
  for (const objective of result.objective) {
    if (objective.name === 'incompleteOrders' || objective.name === 'weightedTardiness') {
      objective.value = objective.name === 'incompleteOrders' ? 1 : 9_199
      objective.bound = objective.value
      objective.referenceValue = 0
    }
  }
  return result
}

export function syncVer02State(result: Ver02Result, operationId: string): void {
  const segments = result.segments.filter(candidate => candidate.operationId === operationId)
  const etat = result.operationStates.find(candidate => candidate.operationId === operationId)
  if (!etat) return
  if (segments.length === 0) {
    etat.placed = false
    delete etat.slotId
    delete etat.firstStart
    delete etat.realEnd
    return
  }
  etat.placed = true
  etat.slotId = segments[0]!.slotId
  etat.firstStart = Math.min(...segments.map(candidate => candidate.start))
  etat.realEnd = Math.max(...segments.map(candidate => candidate.end))
  etat.durationSeconds = segments.reduce((sum, candidate) => sum + candidate.end - candidate.start, 0)
  etat.setupSeconds = segments.reduce((sum, candidate) => sum + (candidate.phases?.setup ?? 0), 0)
  etat.phases = segments.reduce<Ver02Phase>((total, candidate) => ({
    setup: total.setup + (candidate.phases?.setup ?? 0),
    startup: total.startup + (candidate.phases?.startup ?? 0),
    run: total.run + (candidate.phases?.run ?? 0),
    unallocated: total.unallocated + (candidate.phases?.unallocated ?? 0),
  }), { setup: 0, startup: 0, run: 0, unallocated: 0 })
  result.segments.sort((a, b) => a.start - b.start || a.end - b.end || a.operationId.localeCompare(b.operationId))
  result.segments.forEach((candidate, index) => { candidate.index = index })
}
