import { describe, expect, it } from 'vitest'

import { SolutionVerification, validerSimulationInputCourante } from '@mespa/contracts'

import {
  VER02,
  VER02_HORIZON,
  createVer02Input,
  createVer02PartialResult,
  createVer02Result,
  syncVer02State,
  ver02Iso,
} from '../../contracts/test/ver-02-fixture.js'
import { VER02_MUTATIONS } from '../../contracts/test/ver-02-mutations.js'
import { verifyOriginalSolution, verifyPersistedSolution } from '../src/verificateur.js'

const checkedAt = new Date('2027-01-11T08:00:00Z')

describe('VER-02 · contrôle contre la photographie originale', () => {
  it('accepte le MICRO avec deux ressources, un verrou et des intervalles adjacents', () => {
    const input = validerSimulationInputCourante(createVer02Input())
    const result = createVer02Result(input)
    const decision = verifyOriginalSolution({ input, result, checkedAt })
    expect(decision.decision).toBe('ACCEPTED')
    expect(decision.physicalValid).toBe(true)
    expect(decision.complete).toBe(true)
    expect(decision.engagementCandidate).toBe(true)
    expect(decision.violations).toEqual([])
  })

  it('choisit la contrainte active selon les identifiants et non selon l’ordre du tableau source', () => {
    const candidate = createVer02Input()
    candidate.operations.reverse()
    const input = validerSimulationInputCourante(candidate)
    const result = createVer02PartialResult(input)
    const firstReason = {
      code: 'TIME_LIMIT',
      detail: 'recherche interrompue avant placement de l’opération',
      params: { orderId: VER02.order1 },
    } as const
    result.unplaced.unshift({ operationId: VER02.operationA, reasons: [firstReason] })
    result.orderExplanations.find(explanation => explanation.id === VER02.order1)!.activeConstraint = firstReason

    const decision = verifyOriginalSolution({ input, result, checkedAt })
    expect(decision.violations).not.toContainEqual(expect.objectContaining({
      code: 'INDICATOR_MISMATCH',
      detail: 'contrainte explicable altérée pour activeConstraint',
      entityId: VER02.order1,
    }))
  })

  it('rattache les priorités et les profils à leur propre section', () => {
    const candidate = createVer02Input()
    const firstSection = candidate.sections[0]!
    const secondSection = {
      ...firstSection,
      id: '33333333-3333-4333-8333-333333333334',
      code: 'MICRO-VER-02-B',
      profileId: '44444444-4444-4444-8444-444444444446',
      profileVersion: 8,
      priorities: firstSection.priorities.map(criterion => ({ ...criterion })),
      zones: { ...firstSection.zones! },
    }
    const thirdResourceId = '99999999-9999-4999-8999-999999999993'
    const thirdSlotId = '44444444-4444-4444-8444-444444444443'
    candidate.sections.push(secondSection)
    for (const orderId of [VER02.order1, VER02.orderX]) {
      candidate.workOrders.find(order => order.id === orderId)!.sectionId = secondSection.id
    }
    for (const resource of candidate.resources) resource.sectionId = secondSection.id
    candidate.resources.push({
      id: thirdResourceId,
      sectionId: firstSection.id,
      code: 'M-VER-3',
      slots: [{
        id: thirdSlotId,
        label: 'Slot VER 3',
        initialSetupKey: null,
        windows: structuredClone(candidate.resources[0]!.slots[0]!.windows),
      }],
    })
    candidate.operations.find(operation => operation.id === VER02.operationLock)!.eligibleSlotIds = [thirdSlotId]
    candidate.activeSegments.find(segment => segment.operationId === VER02.operationLock)!.slotId = thirdSlotId
    candidate.locks[0]!.slotId = thirdSlotId
    const input = validerSimulationInputCourante(candidate)
    const result = createVer02Result(input)
    const lockSegment = result.segments.find(segment => segment.operationId === VER02.operationLock)!
    lockSegment.slotId = thirdSlotId
    lockSegment.resourceId = thirdResourceId
    result.operationStates.find(state => state.operationId === VER02.operationLock)!.slotId = thirdSlotId
    const lockStability = result.stability.find(explanation => explanation.operationId === VER02.operationLock)!
    lockStability.referenceSlotId = thirdSlotId
    lockStability.proposedSlotId = thirdSlotId
    const movedExplanation = result.orderExplanations.find(explanation => explanation.id === VER02.order1)!
    movedExplanation.startingRank = 1
    movedExplanation.profileId = secondSection.profileId
    movedExplanation.profileVersion = secondSection.profileVersion
    const fixedExplanation = result.orderExplanations.find(explanation => explanation.id === VER02.order2)!
    fixedExplanation.profileId = firstSection.profileId
    fixedExplanation.profileVersion = firstSection.profileVersion

    const decision = verifyOriginalSolution({ input, result, checkedAt })
    expect(decision.violations).toEqual([])
    expect(decision.decision).toBe('ACCEPTED')

    movedExplanation.profileId = firstSection.profileId
    const altered = verifyOriginalSolution({ input, result, checkedAt })
    expect(altered.decision).toBe('REJECTED')
    expect(altered.violations).toContainEqual(expect.objectContaining({
      code: 'PROFILE_MISMATCH',
      entity: 'order',
      entityId: VER02.order1,
      expected: secondSection.profileId,
      observed: firstSection.profileId,
    }))
  })

  it('impose une borne externe absente des précédences projetées', () => {
    const predecessorId = 'ffffffff-ffff-4fff-8fff-fffffffffffe'
    const candidate = createVer02Input()
    candidate.externalBounds = [{
      id: 'abababab-abab-4aba-8aba-abababababab',
      operationId: VER02.operationB,
      predecessorOperationId: predecessorId,
      source: 'ERP-VER-02',
      minDelaySeconds: 3_600,
      maxDelaySeconds: VER02_HORIZON,
      completedAt: ver02Iso(3_600),
    }]
    const input = validerSimulationInputCourante(candidate)
    const result = createVer02Result(input)
    expect(verifyOriginalSolution({ input, result, checkedAt }).violations).toEqual([])

    const segment = result.segments.find(candidateSegment => candidateSegment.operationId === VER02.operationB)!
    segment.start = 7_100
    segment.end = 10_700
    syncVer02State(result, VER02.operationB)
    const decision = verifyOriginalSolution({ input, result, checkedAt })
    expect(decision.violations).toContainEqual(expect.objectContaining({
      code: 'PREDECESSOR_NOT_SCHEDULABLE',
      operationId: VER02.operationB,
      expected: 7_200,
      observed: 7_100,
      detail: expect.stringContaining(predecessorId),
    }))
  })

  it('conserve les engagements externes dans les ensembles et les calendriers', () => {
    const operationId = 'ffffffff-ffff-4fff-8fff-fffffffffffd'
    const candidate = createVer02Input()
    const slot = candidate.resources.find(resource => resource.id === VER02.resource1)!.slots[0]!
    candidate.externalCommitments = [{
      sectionId: candidate.sections[0]!.id,
      operationId,
      orderId: VER02.orderX,
      slotId: VER02.slot1,
      resourceId: VER02.resource1,
      poolIds: [],
      startAt: ver02Iso(3_601),
      endAt: ver02Iso(7_200),
      durationSeconds: 3_599,
      workforceNeeds: [],
      phases: { setup: 0, startup: 0, run: 3_599, unallocated: 0 },
      setupSeconds: 0,
      interruptible: false,
      pauseRule: 'AUCUNE',
      eligibleSlotIds: [VER02.slot1],
      started: false,
      createdAt: candidate.referenceDate,
      windows: structuredClone(slot.windows),
    }]
    const input = validerSimulationInputCourante(candidate)
    const result = createVer02Result(input)
    result.reservations.push({
      index: 1,
      operationId,
      orderId: VER02.orderX,
      slotId: VER02.slot1,
      resourceId: VER02.resource1,
      start: 3_601,
      end: 7_200,
      phases: { setup: 0, startup: 0, run: 3_599, unallocated: 0 },
      fixed: true,
    })
    expect(verifyOriginalSolution({ input, result, checkedAt }).violations).toEqual([])

    result.reservations = result.reservations.filter(segment => segment.operationId !== operationId)
    const decision = verifyOriginalSolution({ input, result, checkedAt })
    expect(decision.decision).toBe('REJECTED')
    expect(decision.violations).toContainEqual(expect.objectContaining({
      code: 'RESERVATION_MISMATCH',
      entity: 'operation',
      operationId,
      interval: { start: 3_601, end: 7_200 },
      observed: null,
    }))
  })

  it('retrouve le second prédécesseur même si la projection solveur le supprime', () => {
    const input = validerSimulationInputCourante(createVer02Input())
    const result = createVer02Result(input)
    const segment = result.segments.find(candidate => candidate.operationId === VER02.operationB)!
    segment.start = 7_200
    segment.end = 10_800
    syncVer02State(result, VER02.operationB)

    const decision = verifyOriginalSolution({ input, result, checkedAt })
    expect(decision.decision).toBe('REJECTED')
    expect(decision.violations).toContainEqual(expect.objectContaining({
      code: 'PREDECESSOR_NOT_SCHEDULABLE',
      operationId: VER02.operationB,
      expected: 7_201,
      observed: 7_200,
    }))
  })

  it.each(VER02_MUTATIONS)('détecte la mutation $id avec ses références de conflit', mutation => {
    const candidate = createVer02Input()
    mutation.prepareInput?.(candidate)
    const input = validerSimulationInputCourante(candidate)
    const result = createVer02Result(input)
    mutation.mutate(input, result)

    const decision = verifyOriginalSolution({ input, result, checkedAt })
    expect(decision.decision).toBe('REJECTED')
    for (const code of mutation.codes) {
      expect(decision.violations).toContainEqual(expect.objectContaining({ code }))
    }
    if (mutation.id === 'workforce-exceeded') {
      expect(decision.violations).toContainEqual(expect.objectContaining({
        code: 'WORKFORCE_CAPACITY',
        poolId: VER02.pool,
        interval: { start: 0, end: 600 },
        expected: 2,
        observed: 3,
      }))
    }
    if (mutation.id === 'self-overlap') {
      expect(decision.violations).toContainEqual(expect.objectContaining({
        code: 'INTERLEAVING',
        operationId: VER02.operationA,
        interval: { start: 1_000, end: 2_000 },
        expected: 2_000,
        observed: 1_000,
      }))
    }
    if (mutation.id === 'phase-order-reversed') {
      expect(decision.violations).toContainEqual(expect.objectContaining({
        code: 'SEGMENT_INVALIDE',
        operationId: VER02.operationA,
        interval: { start: 1_800, end: 3_600 },
        detail: expect.stringContaining('ordre des phases'),
      }))
    }
    if (mutation.id === 'unknown-success') {
      expect(decision.physicalValid).toBe(true)
      expect(decision.complete).toBe(false)
      expect(decision.engagementCandidate).toBe(false)
    }
  })

  it('conserve une solution vérifiée quand la dernière passe est interrompue sans solution', () => {
    const input = validerSimulationInputCourante(createVer02Input())
    const result = createVer02Result(input)
    result.status = 'FEASIBLE'
    result.levelReached = result.objective.length - 1
    const last = result.objective.at(-1)!
    last.status = 'UNKNOWN'
    last.value = null
    delete last.bound
    delete last.optimalityGap

    const decision = verifyOriginalSolution({ input, result, checkedAt })
    expect(decision).toMatchObject({
      decision: 'ACCEPTED',
      physicalValid: true,
      complete: true,
      solverStatus: 'FEASIBLE',
      optimalityDeclared: false,
      violations: [],
    })

    const invented = structuredClone(result)
    invented.objective.at(-1)!.value = last.referenceValue ?? 0
    const rejected = verifyOriginalSolution({ input, result: invented, checkedAt })
    expect(rejected.decision).toBe('REJECTED')
    expect(rejected.violations).toContainEqual(expect.objectContaining({
      code: 'OBJECTIVE_MISMATCH',
      entity: 'objective',
      entityId: last.name,
      expected: null,
      observed: last.referenceValue ?? 0,
    }))
  })

  it('distingue un résultat partiel physiquement valide de sa candidature à engagement', () => {
    const input = validerSimulationInputCourante(createVer02Input())
    const result = createVer02PartialResult(input)
    const decision = verifyOriginalSolution({ input, result, checkedAt })
    expect(decision).toMatchObject({
      decision: 'ACCEPTED',
      physicalValid: true,
      complete: false,
      solverStatus: 'OPTIMAL',
      optimalityDeclared: true,
      optimalityCertified: false,
      engagementCandidate: false,
      violations: [],
    })
  })

  it('revalide une preuve persistée et refuse une ancienne version du contrôleur', () => {
    const input = validerSimulationInputCourante(createVer02Input())
    const result = createVer02Result(input)
    result.verificationScope = 'original-snapshot'
    const proof = verifyOriginalSolution({ input, result, checkedAt })
    expect(SolutionVerification.parse(proof)).toEqual(proof)
    const persisted = { ...result, verification: proof }
    expect(verifyPersistedSolution({ input, result: persisted, checkedAt }).decision).toBe('ACCEPTED')

    const obsolete = {
      ...persisted,
      verification: { ...proof, controllerVersion: 'VER-02-1.0.0' },
    }
    const obsoleteDecision = verifyPersistedSolution({ input, result: obsolete, checkedAt })
    expect(obsoleteDecision.decision).toBe('REJECTED')
    expect(obsoleteDecision.violations).toContainEqual(expect.objectContaining({ code: 'CONTROLLER_VERSION_STALE' }))

    const altered = structuredClone(persisted)
    altered.segments[0]!.start = 1
    const alteredDecision = verifyPersistedSolution({ input, result: altered, checkedAt })
    expect(alteredDecision.decision).toBe('REJECTED')
    expect(alteredDecision.violations).toContainEqual(expect.objectContaining({ code: 'FINGERPRINT_MISMATCH' }))

    const alteredProof = {
      ...persisted,
      verification: { ...proof, correlationId: VER02.pool },
    }
    expect(verifyPersistedSolution({ input, result: alteredProof, checkedAt }).violations)
      .toContainEqual(expect.objectContaining({ code: 'PROOF_MISMATCH' }))
    const falseCertification = {
      ...persisted,
      verification: { ...proof, optimalityCertified: true },
    }
    expect(verifyPersistedSolution({ input, result: falseCertification, checkedAt }).violations)
      .toContainEqual(expect.objectContaining({ code: 'PROOF_MISMATCH' }))
  })

  it('refuse une preuve dont la portée ne couvre pas la photographie originale', () => {
    const input = validerSimulationInputCourante(createVer02Input())
    const result = { ...createVer02Result(input), verificationScope: 'supported-constraints' }
    const proof = verifyOriginalSolution({ input, result, checkedAt })
    const decision = verifyPersistedSolution({ input, result: { ...result, verification: proof }, checkedAt })
    expect(decision.decision).toBe('REJECTED')
    expect(decision.violations).toContainEqual(expect.objectContaining({
      code: 'PROOF_MISMATCH',
      expected: 'original-snapshot',
      observed: 'supported-constraints',
    }))
  })
})
