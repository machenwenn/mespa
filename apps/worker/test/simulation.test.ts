import { describe, expect, it } from 'vitest'

import { DEFAULT_OBJECTIVE_LEVELS, DEFAULT_PRIORITY_CRITERIA, SimulationInput, validerSimulationInputCourante } from '@mespa/contracts'
import { ErreurCharge } from '@mespa/domain'
import { chargerCas } from '@mespa/solver-adapter'

import { construireCasSolveur } from '../src/simulation.js'

const REF = '2027-01-11T08:00:00Z'
const OF_1 = '11111111-1111-4111-8111-111111111111'
const OF_2 = '22222222-2222-4222-8222-222222222222'
const OP_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OP_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const SECTION = '33333333-3333-4333-8333-333333333333'
const SLOT = '44444444-4444-4444-8444-444444444444'
const SLOT_2 = '44444444-4444-4444-8444-444444444442'
const RESOURCE_2 = '99999999-9999-4999-8999-999999999992'

function entreeCharge(): SimulationInput {
  return {
    schemaVersion: 1,
    snapshotVersion: 2,
    inputId: '55555555-5555-4555-8555-555555555555',
    correlationId: '66666666-6666-4666-8666-666666666666',
    referenceDate: REF,
    timezone: 'UTC',
    horizonSeconds: 100_000,
    sourceRevision: { planVersion: 0, planVersionId: null },
    activeSegments: [],
    externalCommitments: [],
    externalBounds: [],
    setupRules: [],
    diagnostics: [],
    scenarioDiff: { baseBusinessFingerprint: '0'.repeat(64), changes: [] },
    sections: [{
      id: SECTION,
      code: 'ATELIER-FICTIF',
      profileId: SECTION,
      profileVersion: 1,
      priorities: DEFAULT_PRIORITY_CRITERIA.map(criterion => ({ ...criterion })),
      zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
    }],
    workOrders: [
      {
        id: OF_1,
        sectionId: SECTION,
        state: 'RELEASED',
        quantity: 100,
        unit: 'piece',
        createdAt: REF,
        selected: true,
        snapshotId: '77777777-7777-4777-8777-777777777771',
        routingId: '88888888-8888-4888-8888-888888888881',
        routingVersion: 1,
        releasedAt: REF,
      },
      {
        id: OF_2,
        sectionId: SECTION,
        state: 'RELEASED',
        quantity: 20,
        unit: 'piece',
        createdAt: REF,
        selected: true,
        snapshotId: '77777777-7777-4777-8777-777777777772',
        routingId: '88888888-8888-4888-8888-888888888882',
        routingVersion: 1,
        releasedAt: REF,
      },
    ],
    operations: [
      {
        id: OP_1,
        orderId: OF_1,
        label: 'Usinage OF 1',
        phaseDurations: { setup: 0, startup: 0, run: 3600 },
        quantityReference: 10,
        quantityReferenceUnit: 'piece',
        rawTimeSeconds: 3600,
        efficiencyRatio: 1,
        interruptible: false,
        earliestStart: REF,
        eligibleSlotIds: [SLOT],
        workforceNeeds: [],
        started: false,
        predecessors: [],
        minDelaySeconds: 0,
      },
      {
        id: OP_2,
        orderId: OF_2,
        label: 'Usinage OF 2',
        phaseDurations: { setup: 0, startup: 0, run: 3600 },
        quantityReference: 10,
        quantityReferenceUnit: 'piece',
        rawTimeSeconds: 3600,
        efficiencyRatio: 1,
        interruptible: false,
        earliestStart: REF,
        eligibleSlotIds: [SLOT],
        workforceNeeds: [],
        started: false,
        predecessors: [],
        minDelaySeconds: 0,
      },
    ],
    resources: [{
      id: SECTION,
      sectionId: SECTION,
      code: 'M-01',
      slots: [{
        id: SLOT,
        label: 'Broche',
        windows: [{ from: REF, to: '2027-01-15T08:00:00Z' }],
      }],
    }],
    calendars: [],
    workforcePools: [],
    locks: [],
    planVersions: [],
    parameters: {
      seed: 42,
      threads: 1,
      timeBudgetSeconds: 30,
      objective: { levels: DEFAULT_OBJECTIVE_LEVELS.map(level => ({ ...level })) },
      hypotheses: [],
    },
    engine: { solver: 'cpsat', model: 'test', profile: 'micro', chargeRule: 'CHG-02-rationnel-v1' },
  }
}

interface PreuveCharge {
  chargeRuleVersion: string
  operations: {
    operationId: string
    orderId: string
    totalSeconds: number
    setupSeconds: number
    startupSeconds: number
    runSeconds: number
    remainingSeconds: number
    origin: string
    reservationConservee: boolean
    ruleVersion: string
  }[]
}

function preuveCharge(expected: unknown): PreuveCharge {
  return expected as PreuveCharge
}

function codeErreurWorker(payload: unknown): string {
  try {
    construireCasSolveur(payload)
  } catch (erreur) {
    if (erreur instanceof ErreurCharge) return erreur.code
    throw erreur
  }
  throw new Error('entrée invalide acceptée par le worker')
}

describe('CHG-02 · charge transmise au solveur', () => {
  it('calcule 36 000 s pour 100 pièces à 3 600 s pour dix', () => {
    const entree = SimulationInput.parse(entreeCharge())
    const cas = construireCasSolveur(entree)

    expect(cas.operations.find(job => job.id === OP_1)?.durationSeconds).toBe(36_000)
    const preuve = preuveCharge(cas.expected)
    expect(preuve.operations.find(operation => operation.operationId === OP_1)).toMatchObject({
      orderId: OF_1,
      totalSeconds: 36_000,
      setupSeconds: 0,
      startupSeconds: 0,
      runSeconds: 36_000,
      remainingSeconds: 36_000,
      origin: 'charge-calculee',
    })
    expect(chargerCas(cas).operations.find(job => job.id === OP_1)?.durationSeconds).toBe(36_000)
  })

  it('projette les millisecondes sans relâcher les contraintes variables', () => {
    const entree = entreeCharge()
    entree.referenceDate = '2027-01-11T08:00:00.600Z'
    entree.workOrders = [{
      ...entree.workOrders[0]!,
      quantity: 10,
      dueDate: '2027-01-11T09:00:00.400Z',
    }]
    entree.operations = [{
      ...entree.operations[0]!,
      earliestStart: '2027-01-11T08:00:01.200Z',
    }]
    entree.resources[0]!.slots[0]!.windows = [{
      from: '2027-01-11T08:00:00.200Z',
      to: '2027-01-11T10:00:00.400Z',
    }]

    const cas = construireCasSolveur(SimulationInput.parse(entree))
    expect(cas.slots[0]?.windows).toEqual([{ start: 0, end: 7199 }])
    expect(cas.operations[0]).toMatchObject({ release: 1, due: 3599 })
    expect(() => chargerCas(cas)).not.toThrow()
  })

  it('conserve les identités et charges avec deux OF et les tableaux inversés', () => {
    const normal = entreeCharge()
    const inverse = entreeCharge()
    inverse.workOrders.reverse()
    inverse.operations.reverse()

    const casNormal = construireCasSolveur(SimulationInput.parse(normal))
    const casInverse = construireCasSolveur(SimulationInput.parse(inverse))
    const durations = Object.fromEntries(casNormal.operations.map(job => [job.id, job.durationSeconds]))
    expect(durations).toEqual({ [OP_1]: 36_000, [OP_2]: 7_200 })
    expect(casInverse).toEqual(casNormal)
  })

  it('transmet le reste validé de 900 s et omet le reste nul confirmé', () => {
    const entree = entreeCharge()
    entree.operations[0] = {
      ...entree.operations[0]!,
      started: true,
      progress: {
        conformingQuantity: 40,
        completedPhases: ['setup', 'startup'],
        validatedRemainingSeconds: 900,
        validatedAt: REF,
      },
    }
    entree.operations[1] = {
      ...entree.operations[1]!,
      started: true,
      progress: { validatedRemainingSeconds: 0, validatedAt: REF },
    }

    const cas = construireCasSolveur(SimulationInput.parse(entree))
    expect(cas.operations).toHaveLength(1)
    expect(cas.operations[0]).toMatchObject({
      id: OP_1,
      durationSeconds: 900,
      phases: { setup: 0, startup: 0, run: 0, unallocated: 900 },
      invalidReason: { code: 'LOCK_CONFLICT' },
    })
    expect(cas.unsupportedConstraints).toContain('remaining-phase-allocation')
    expect(cas.operations.some(job => job.durationSeconds === 1)).toBe(false)
    const preuve = preuveCharge(cas.expected)
    expect(preuve.operations.find(operation => operation.operationId === OP_2)).toMatchObject({
      remainingSeconds: 0,
      origin: 'reste-valide',
    })
  })

  it('transmet 21 600 s après 40 pièces conformes et phases initiales terminées', () => {
    const entree = entreeCharge()
    entree.operations = [{
      ...entree.operations[0]!,
      started: true,
      progress: { conformingQuantity: 40, completedPhases: ['setup', 'startup'] },
    }]

    const cas = construireCasSolveur(SimulationInput.parse(entree))
    expect(cas.operations[0]).toMatchObject({ id: OP_1, durationSeconds: 21_600 })
    const preuve = preuveCharge(cas.expected)
    expect(preuve.operations[0]).toMatchObject({ totalSeconds: 36_000, remainingSeconds: 21_600, origin: 'quantite-restante' })
  })

  it('retranche uniquement le travail sur les plages ouvertes', () => {
    const entree = entreeCharge()
    entree.referenceDate = '2027-01-12T08:00:00Z'
    entree.workOrders = [{ ...entree.workOrders[0]!, quantity: 10 }]
    entree.operations = [{
      ...entree.operations[0]!,
      rawTimeSeconds: 7200,
      started: true,
      progress: {
        workStartedAt: '2027-01-11T16:00:00Z',
        openWindows: [
          { from: '2027-01-11T16:00:00Z', to: '2027-01-11T17:00:00Z' },
          { from: '2027-01-12T08:00:00Z', to: '2027-01-12T17:00:00Z' },
        ],
      },
    }]

    const cas = construireCasSolveur(SimulationInput.parse(entree))
    expect(cas.operations[0]).toMatchObject({ id: OP_1, durationSeconds: 3_600 })
    expect((preuveCharge(cas.expected)).operations[0]?.origin).toBe('travail-consomme')
  })

  it('expose les codes du domaine sans créer de durée de remplacement', () => {
    const referenceZero = entreeCharge()
    referenceZero.operations[0]!.quantityReference = 0
    expect(codeErreurWorker(referenceZero)).toBe('quantity-reference-not-positive')

    const uniteIncoherente = entreeCharge()
    uniteIncoherente.operations[0]!.quantityReferenceUnit = 'kg'
    expect(codeErreurWorker(uniteIncoherente)).toBe('unit-mismatch')

    const orpheline = entreeCharge()
    orpheline.workOrders = [orpheline.workOrders[0]!]
    orpheline.operations = [orpheline.operations[0]!]
    orpheline.operations[0]!.orderId = '99999999-9999-4999-8999-999999999999'
    expect(codeErreurWorker(orpheline)).toBe('work-order-not-found')
  })

  it('refuse une règle de charge dépassée et demande un recalcul explicite', () => {
    const entree = entreeCharge()
    entree.engine.chargeRule = 'CHG-01'
    expect(codeErreurWorker(entree)).toBe('charge-rule-stale')
  })

  it('valide et transmet les hypothèses typées sans muter la photographie', () => {
    const entree = entreeCharge()
    entree.resources[0]!.slots[0]!.windows = [
      { from: REF, to: '2027-01-11T09:00:00Z' },
      { from: '2027-01-11T12:00:00Z', to: '2027-01-11T13:00:00Z' },
    ]
    entree.parameters.hypotheses = [
      {
        id: '12121212-1212-4121-8121-121212121211',
        kind: 'breakdown',
        label: 'Panne ciblée',
        detail: 'Ressource réelle du fixture',
        resourceId: SECTION,
        startAt: REF,
        endAt: '2027-01-11T09:00:00Z',
      },
      {
        id: '12121212-1212-4121-8121-121212121212',
        kind: 'urgency',
        label: 'Urgence ciblée',
        detail: 'OF réel du fixture',
        workOrderId: OF_1,
        weight: 5,
      },
      {
        id: '12121212-1212-4121-8121-121212121213',
        kind: 'overtime',
        label: 'Heures ciblées',
        detail: 'Ressource réelle du fixture',
        resourceId: SECTION,
        startAt: '2027-01-11T10:00:00Z',
        endAt: '2027-01-11T12:00:00Z',
      },
    ]
    const avant = JSON.stringify(entree)
    const cas = construireCasSolveur(entree)
    expect(JSON.stringify(entree)).toBe(avant)
    expect(cas.expected?.hypotheses).toEqual(validerSimulationInputCourante(entree).parameters.hypotheses)
    expect(cas.operations.find(job => job.id === OP_1)?.weight).toBe(20_000)
    expect(cas.operations.find(job => job.id === OP_2)?.weight).toBe(1)
    expect(cas.slots[0]?.windows).toEqual([{ start: 7_200, end: 18_000 }])

    const invalide = entreeCharge()
    invalide.parameters.hypotheses = [{
      id: '12121212-1212-4121-8121-121212121214',
      kind: 'breakdown',
      label: 'Cible absente',
      detail: 'Ressource hors périmètre',
      resourceId: crypto.randomUUID(),
      startAt: REF,
      endAt: '2027-01-11T09:00:00Z',
    }]
    expect(() => construireCasSolveur(invalide)).toThrowError(expect.objectContaining({ code: 'reference-invalid' }))
  })

  it('revalide le schéma persisté au lieu de faire une assertion de type', () => {
    const entree = entreeCharge() as SimulationInput & { payloadClient?: unknown }
    entree.payloadClient = { operations: [{ durationSeconds: 1 }] }
    expect(() => construireCasSolveur(entree)).toThrow()

    const horizonInvalide = entreeCharge()
    horizonInvalide.horizonSeconds = 59
    expect(() => construireCasSolveur(horizonInvalide)).toThrowError(expect.objectContaining({ code: 'reference-invalid' }))

    const tropDHypotheses = entreeCharge()
    tropDHypotheses.parameters.hypotheses = Array.from({ length: 21 }, () => ({
      id: crypto.randomUUID(),
      kind: 'urgency' as const,
      label: 'Urgence',
      detail: 'Limite de scénario',
      workOrderId: OF_1,
      weight: 5,
    }))
    expect(() => construireCasSolveur(tropDHypotheses)).toThrowError(expect.objectContaining({ code: 'reference-invalid' }))
  })
})

describe('OPT-04 · projection industrielle depuis la photographie', () => {
  it('conserve les UUID, fenêtres, éligibilités, précédences et réglages', () => {
    const entree = entreeCharge()
    entree.resources[0]!.slots[0]!.initialSetupKey = 'SERIE-A'
    entree.resources.push({
      id: RESOURCE_2,
      sectionId: SECTION,
      code: 'M-02',
      slots: [{
        id: SLOT_2,
        label: 'Broche 2',
        initialSetupKey: null,
        windows: [{ from: '2027-01-11T09:00:00Z', to: '2027-01-11T12:00:00Z' }],
      }],
    })
    entree.operations[0]!.eligibleSlotIds = [SLOT_2]
    entree.operations[1]!.predecessors = [{ operationId: OP_1, minDelaySeconds: 60, maxDelaySeconds: 120 }]
    entree.setupRules = [{
      id: '12121212-1212-4121-8121-121212121215',
      sectionId: SECTION,
      fromSetupKey: 'SERIE-A',
      toSetupKey: 'SERIE-B',
      setupSeconds: 900,
    }]

    const cas = construireCasSolveur(entree)
    expect(cas.format).toBe('mespa-industrial-v1')
    expect(cas).not.toHaveProperty('machineCount')
    expect(cas.slots.find(slot => slot.id === SLOT_2)).toMatchObject({
      resourceId: RESOURCE_2,
      windows: [{ start: 3_600, end: 14_400 }],
      initialSetupKey: null,
    })
    expect(cas.slots.find(slot => slot.id === SLOT)?.initialSetupKey).toBe('SERIE-A')
    expect(cas.operations.find(operation => operation.id === OP_1)?.eligibleSlotIds).toEqual([SLOT_2])
    expect(cas.operations.find(operation => operation.id === OP_2)?.predecessors).toEqual([{
      operationId: OP_1,
      minDelaySeconds: 60,
      maxDelaySeconds: 120,
      completedEndSeconds: undefined,
    }])
    expect(cas.setupRules[0]).toMatchObject({ fromSetupKey: 'SERIE-A', toSetupKey: 'SERIE-B', setupSeconds: 900 })
  })

  it('conserve le délai maximal dans l’amorce de référence', () => {
    const entree = entreeCharge()
    const successorId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    entree.workOrders = entree.workOrders.map(order => ({ ...order, quantity: 10 }))
    entree.operations[0] = {
      ...entree.operations[0]!,
      started: true,
      progress: { validatedRemainingSeconds: 3600, validatedAt: REF },
    }
    entree.operations[1] = {
      ...entree.operations[1]!,
      started: true,
      progress: { validatedRemainingSeconds: 3600, validatedAt: REF },
    }
    entree.operations.push({
      ...entree.operations[1]!,
      id: successorId,
      started: false,
      progress: undefined,
      predecessors: [{ operationId: OP_1, minDelaySeconds: 0, maxDelaySeconds: 120 }],
    })
    entree.activeSegments = [
      {
        operationId: OP_1,
        orderId: OF_1,
        sectionId: SECTION,
        slotId: SLOT,
        startAt: REF,
        endAt: '2027-01-11T09:00:00Z',
      },
      {
        operationId: OP_2,
        orderId: OF_2,
        sectionId: SECTION,
        slotId: SLOT,
        startAt: '2027-01-11T09:00:00Z',
        endAt: '2027-01-11T10:00:00Z',
      },
    ]

    const cas = construireCasSolveur(entree)
    const successor = cas.operations.find(operation => operation.id === successorId)
    expect(successor?.hintSegments).toEqual([])
    expect(successor?.hintPlaced).toBe(false)
  })

  it('distingue le réglage de base du réglage observé dans une réservation', () => {
    const entree = entreeCharge()
    entree.workOrders[1]!.selected = false
    entree.selection = [OF_1]
    entree.operations[1]!.phaseDurations.setup = 60
    entree.operations[1]!.setupKey = 'FAMILY-0'
    entree.activeSegments = [{
      operationId: OP_2,
      orderId: OF_2,
      sectionId: SECTION,
      slotId: SLOT,
      startAt: REF,
      endAt: '2027-01-11T09:00:00Z',
      phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
    }]

    const cas = construireCasSolveur(entree)
    expect(cas.reservations[0]).toMatchObject({
      operationId: OP_2,
      setupKey: 'FAMILY-0',
      setupSeconds: 0,
      baseSetupSeconds: 60,
      phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
    })
    expect(chargerCas(cas).reservations[0]).toMatchObject({ setupSeconds: 0, baseSetupSeconds: 60 })
  })

  it('réserve le travail hors sélection sans le proposer à nouveau', () => {
    const entree = entreeCharge()
    entree.workOrders[1]!.selected = false
    entree.selection = [OF_1]
    entree.activeSegments = [{
      operationId: OP_2,
      orderId: OF_2,
      sectionId: SECTION,
      slotId: SLOT,
      startAt: REF,
      endAt: '2027-01-11T09:00:00Z',
    }]

    const cas = construireCasSolveur(entree)
    expect(cas.operations.map(operation => operation.id)).toEqual([OP_1])
    expect(cas.reservations).toHaveLength(1)
    expect(cas.reservations[0]).toMatchObject({
      operationId: OP_2,
      orderId: OF_2,
      slotId: SLOT,
      start: 0,
      end: 3_600,
      external: false,
    })
  })
})

describe('HUM-02 · projection du personnel par phase et par plage', () => {
  const POOL = '88888888-8888-4888-8888-888888888888'

  it('conserve les besoins nuls et les capacités 8, 5 et 2 sans les déclarer non prises en charge', () => {
    const entree = entreeCharge()
    entree.operations[0]!.workforceNeeds = [{ poolId: POOL, setup: 1, startup: 0, run: 0 }]
    entree.workforcePools = [{
      id: POOL,
      sectionId: SECTION,
      code: 'EQUIPE-A',
      windows: [
        { from: '2027-01-11T10:00:00Z', to: '2027-01-11T11:00:00Z', headcount: 2 },
        { from: REF, to: '2027-01-11T09:00:00Z', headcount: 8 },
        { from: '2027-01-11T09:00:00Z', to: '2027-01-11T10:00:00Z', headcount: 5 },
      ],
    }]

    const cas = construireCasSolveur(entree)
    expect(cas.unsupportedConstraints).not.toContain('workforce-phases')
    expect(cas.operations.find(operation => operation.id === OP_1)?.workforceNeeds).toEqual([
      { poolId: POOL, setup: 1, startup: 0, run: 0 },
    ])
    expect(cas.workforcePools.map(window => window.headcount)).toEqual([8, 5, 2])
  })

  it('refuse les plages ambiguës et une réservation fixe sans phases', () => {
    const ambiguous = entreeCharge()
    ambiguous.workforcePools = [{
      id: POOL,
      sectionId: SECTION,
      code: 'EQUIPE-A',
      windows: [
        { from: REF, to: '2027-01-11T10:00:00Z', headcount: 8 },
        { from: '2027-01-11T09:00:00Z', to: '2027-01-11T11:00:00Z', headcount: 5 },
      ],
    }]
    expect(() => construireCasSolveur(ambiguous)).toThrowError(expect.objectContaining({ code: 'reference-invalid' }))

    const fixed = entreeCharge()
    fixed.workOrders[0]!.quantity = 10
    fixed.operations = [{
      ...fixed.operations[0]!,
      started: false,
      workforceNeeds: [{ poolId: POOL, setup: 0, startup: 0, run: 1 }],
    }]
    fixed.workOrders = [fixed.workOrders[0]!]
    fixed.activeSegments = [{
      operationId: OP_1,
      orderId: OF_1,
      sectionId: SECTION,
      slotId: SLOT,
      startAt: REF,
      endAt: '2027-01-11T09:00:00Z',
    }]
    fixed.workforcePools = [{
      id: POOL,
      sectionId: SECTION,
      code: 'EQUIPE-A',
      windows: [{ from: REF, to: '2027-01-11T09:00:00Z', headcount: 1 }],
    }]
    fixed.locks = [{
      id: '12121212-1212-4121-8121-121212121216',
      operationId: OP_1,
      slotId: SLOT,
      startAt: REF,
      endAt: '2027-01-11T09:00:00Z',
      reason: 'Verrou HUM-02',
      authorId: '99999999-9999-4999-8999-999999999999',
      createdAt: REF,
      planVersion: 1,
    }]
    expect(() => construireCasSolveur(fixed)).toThrowError(expect.objectContaining({ code: 'reference-invalid' }))

    fixed.activeSegments[0]!.phases = { setup: 0, startup: 0, run: 3600, unallocated: 0 }
    const cas = construireCasSolveur(fixed)
    expect(cas.operations[0]?.fixedSegments[0]?.phases).toEqual({ setup: 0, startup: 0, run: 3600, unallocated: 0 })

    fixed.operations[0]!.workforceNeeds = [{ poolId: POOL, setup: 0, startup: 0, run: 0 }]
    delete fixed.activeSegments[0]!.phases
    const zero = construireCasSolveur(fixed)
    expect(zero.operations[0]?.fixedSegments[0]?.phases).toBeUndefined()
    expect(zero.operations[0]?.workforceNeeds).toEqual([{ poolId: POOL, setup: 0, startup: 0, run: 0 }])
  })
})

describe('PRI-02 · reproduction des défauts de priorité et de stabilité', () => {
  it('conserve un engagement dans le gel et transmet les objectifs au lieu de les déclarer absents', () => {
    const entree = entreeCharge()
    entree.workOrders = [{ ...entree.workOrders[0]!, quantity: 10 }]
    entree.operations = [entree.operations[0]!]
    entree.sections[0]!.zones = { frozenUntilSeconds: 86_400, limitedUntilSeconds: 259_200 }
    entree.sections[0]!.priorities = DEFAULT_PRIORITY_CRITERIA.map(criterion => ({ ...criterion }))
    entree.parameters.objective = { levels: [
      { name: 'incompleteOrders', weight: 1 },
      { name: 'weightedTardiness', weight: 1 },
      { name: 'limitedMoves', weight: 1 },
      { name: 'setupCost', weight: 1 },
      { name: 'makespan', weight: 1 },
    ] }
    entree.activeSegments = [{
      operationId: OP_1,
      orderId: OF_1,
      sectionId: SECTION,
      slotId: SLOT,
      startAt: '2027-01-12T07:59:59Z',
      endAt: '2027-01-12T08:59:59Z',
    }]

    const cas = construireCasSolveur(entree)
    expect(cas.operations[0]?.fixedRequired).toBe(true)
    expect(cas.operations[0]?.fixedSegments).toHaveLength(1)
    expect(cas.unsupportedConstraints).toEqual([])
  })

  it('distingue une urgence expirée dans les valeurs explicables par OF', () => {
    const entree = entreeCharge()
    entree.workOrders[0]!.urgency = {
      declared: true,
      motive: 'Urgence expirée fictive',
      authorId: '99999999-9999-4999-8999-999999999999',
      validUntil: '2027-01-11T07:59:59Z',
      weight: 50,
    }

    const cas = construireCasSolveur(entree) as unknown as {
      orders?: { id: string; urgency: { active: boolean; expired: boolean } }[]
    }
    expect(cas.orders?.find(order => order.id === OF_1)?.urgency).toMatchObject({ active: false, expired: true })
  })

  it('explicite une référence nulle pour une classe dont tous les OF sont complets', () => {
    const cas = construireCasSolveur(SimulationInput.parse(entreeCharge()))
    expect(cas.orders?.every(order => order.referenceEnd !== undefined)).toBe(true)
    expect(cas.referenceObjective?.['incompleteOrders:standard']).toBe(0)
  })

  it('compte les OF incomplets dans la référence sans leur score de priorité', () => {
    const entree = entreeCharge()
    entree.horizonSeconds = 3600
    entree.workOrders[0]!.quantity = 10
    const cas = construireCasSolveur(SimulationInput.parse(entree))
    expect(cas.referenceObjective?.['incompleteOrders:standard']).toBe(1)
  })
})
