import { describe, expect, it } from 'vitest'

import { validerSimulationInputCourante, type SolutionVerification } from '@mespa/contracts'
import { verifyOriginalSolution } from '@mespa/domain'

import {
  VER02,
  VER02_REF,
  createVer02Input,
  createVer02PartialResult,
  createVer02Result,
  syncVer02State,
  ver02Iso,
} from '../../contracts/test/ver-02-fixture.js'
import { assurerResultatSimulationEngageable, segmentsDeResultatIndustriel } from '../src/photographie.js'

const checkedAt = new Date('2027-01-11T08:00:00Z')

function validPersistedResult(multisegment = false) {
  const candidate = createVer02Input()
  if (multisegment) {
    candidate.operations.find(operation => operation.id === VER02.operationA)!.interruptible = true
  }
  const input = validerSimulationInputCourante(candidate)
  const result = createVer02Result(input)
  if (multisegment) {
    const original = result.segments.find(segment => segment.operationId === VER02.operationA)!
    const first = { ...original, end: 1_800, phases: { setup: 600, startup: 0, run: 1_200, unallocated: 0 } }
    const second = { ...original, start: 1_800, phases: { setup: 0, startup: 0, run: 1_800, unallocated: 0 } }
    result.segments.splice(result.segments.indexOf(original), 1, first, second)
    syncVer02State(result, VER02.operationA)
    result.workforce[0]!.intervals.splice(1, 1,
      { start: 600, end: 1_800, demand: 1, committed: 0, available: 2, deficit: 0, binding: false },
      { start: 1_800, end: 3_600, demand: 1, committed: 0, available: 2, deficit: 0, binding: false },
    )
  }
  result.verificationScope = 'original-snapshot'
  const verification = verifyOriginalSolution({ input, result, checkedAt })
  expect(verification.decision).toBe('ACCEPTED')
  result.verification = verification
  return { input, result }
}

describe('VER-02 · consommation du résultat industriel vérifié', () => {
  it('convertit les segments multiples sans perdre les UUID, les bornes ou les phases', () => {
    const { input, result } = validPersistedResult(true)
    expect(() => assurerResultatSimulationEngageable(result, input, checkedAt)).not.toThrow()
    const segments = segmentsDeResultatIndustriel(input, result)
    expect(segments).toHaveLength(5)
    expect(segments.slice(0, 2)).toEqual([
      {
        operationId: VER02.operationA,
        slotId: VER02.slot1,
        startAt: new Date(VER02_REF),
        endAt: new Date(ver02Iso(1_800)),
        phases: { setup: 600, startup: 0, run: 1_200, unallocated: 0 },
      },
      {
        operationId: VER02.operationA,
        slotId: VER02.slot1,
        startAt: new Date(ver02Iso(1_800)),
        endAt: new Date(ver02Iso(3_600)),
        phases: { setup: 0, startup: 0, run: 1_800, unallocated: 0 },
      },
    ])
    expect(segments.some(segment => segment.operationId === VER02.operationX)).toBe(false)
  })

  it('interdit un résultat incomplet même avec une preuve refusée cohérente', () => {
    const { input, result } = validPersistedResult()
    result.complete = false
    result.engageable = false
    result.unsupportedConstraints = ['workforce-phases']
    result.verification = verifyOriginalSolution({ input, result, checkedAt })
    expect(result.verification).toMatchObject({ decision: 'REJECTED' })
    expect(() => assurerResultatSimulationEngageable(result, input, checkedAt)).toThrowError(expect.objectContaining({ code: 'CONFLICT' }))
    expect(() => segmentsDeResultatIndustriel(input, result)).toThrowError(expect.objectContaining({ code: 'CONFLICT' }))
  })

  it('refuse à la consommation un partiel valide qui ne peut pas être engagé', () => {
    const input = validerSimulationInputCourante(createVer02Input())
    const result = createVer02PartialResult(input)
    result.verification = verifyOriginalSolution({ input, result, checkedAt })
    expect(result.verification).toMatchObject({ decision: 'ACCEPTED', complete: false, engagementCandidate: false })
    expect(() => assurerResultatSimulationEngageable(result, input, checkedAt))
      .toThrowError(expect.objectContaining({ code: 'CONFLICT' }))
    expect(() => segmentsDeResultatIndustriel(input, result))
      .toThrowError(expect.objectContaining({ code: 'CONFLICT' }))
  })

  it('interdit le vieux format simplifié sur le chemin industriel', () => {
    const { input } = validPersistedResult()
    expect(() => assurerResultatSimulationEngageable({ verified: true, assignments: [] }, input, checkedAt)).toThrowError(expect.objectContaining({ code: 'CONFLICT' }))
  })

  it('exige une nouvelle vérification quand le contrôleur a changé', () => {
    const { input, result } = validPersistedResult()
    const proof = result.verification as SolutionVerification
    const obsolete = {
      ...result,
      verification: { ...proof, controllerVersion: 'VER-02-0.9.0' },
    }
    expect(() => assurerResultatSimulationEngageable(obsolete, input, checkedAt)).toThrowError(expect.objectContaining({ code: 'VERSION_STALE' }))
  })
})
