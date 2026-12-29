import { describe, expect, it } from 'vitest'

import { comparerOperations, comparabiliteResultatScenario, comparabiliteScenarios } from '../src/comparaison.js'
import type { PlanOperation, PlanSegment } from '../src/plan.js'

const operations: PlanOperation[] = [
  {
    id: 'op-a', orderId: 'of-a', durationSeconds: 3600, interruptible: true,
    minDelaySeconds: 0, slotIds: ['slot-a'], setupSeconds: 0, workforce: [],
    started: false, createdSeconds: 0,
  },
  {
    id: 'op-b', orderId: 'of-b', durationSeconds: 3600, interruptible: false,
    minDelaySeconds: 0, slotIds: ['slot-a'], setupSeconds: 0, workforce: [],
    started: false, createdSeconds: 0,
  },
]

const segment = (operationId: string, start: number, end = start + 3600): PlanSegment => ({
  operationId,
  slotId: 'slot-a',
  start,
  end,
})

describe('CMP-02 · comparaison de scénarios', () => {
  it('distingue ajout, retrait, déplacement, inchangé et non placé', () => {
    const differences = comparerOperations(
      [segment('op-a', 0), segment('op-b', 3600)],
      [segment('op-a', 600)],
      operations,
      { frozenUntilSeconds: 0, limitedUntilSeconds: 7200 },
    )
    expect(differences.find(difference => difference.operationId === 'op-a')).toMatchObject({
      statut: 'deplace', deltaSeconds: 600, zone: 'limitee',
    })
    expect(differences.find(difference => difference.operationId === 'op-b')).toMatchObject({
      statut: 'non-place', segmentsRetires: 1,
    })

    const avecAjout = comparerOperations([], [segment('op-a', 0)], operations, {
      frozenUntilSeconds: 0,
      limitedUntilSeconds: 7200,
    })
    expect(avecAjout.find(difference => difference.operationId === 'op-a')?.statut).toBe('ajoute')
    expect(avecAjout.find(difference => difference.operationId === 'op-b')?.statut).toBe('non-place')

    const inchange = comparerOperations([segment('op-a', 0)], [segment('op-a', 0)], operations, {
      frozenUntilSeconds: 0,
      limitedUntilSeconds: 7200,
    })
    expect(inchange.find(difference => difference.operationId === 'op-a')?.statut).toBe('inchang')
  })

  it('refuse le classement global si la sélection, l’horizon ou la référence diffère', () => {
    const base = {
      sectionId: 'section-a',
      referenceDate: '2027-01-11T00:00:00.000Z',
      horizonSeconds: 3600,
      selection: ['of-a'],
      planVersionId: 'version-a',
      businessFingerprint: 'empreinte-a',
    }
    expect(comparabiliteScenarios(base, { ...base })).toEqual({ comparable: true, raisons: [] })
    expect(comparabiliteScenarios(base, { ...base, horizonSeconds: 7200 }).comparable).toBe(false)
    expect(comparabiliteScenarios(base, { ...base, selection: ['of-b'] }).comparable).toBe(false)
    expect(comparabiliteScenarios(base, { ...base, planVersionId: 'version-b' }).comparable).toBe(false)
    expect(comparabiliteScenarios(base, { ...base, businessFingerprint: 'empreinte-b' }).comparable).toBe(false)
  })

  it('réserve les classements aux solutions vérifiées sans assimiler UNKNOWN à un plan vide', () => {
    expect(comparabiliteResultatScenario({ solverStatus: 'OPTIMAL', verificationDecision: 'ACCEPTED' }).comparable).toBe(true)
    expect(comparabiliteResultatScenario({ solverStatus: 'FEASIBLE', verificationDecision: 'ACCEPTED' }).comparable).toBe(true)
    expect(comparabiliteResultatScenario({ solverStatus: 'UNKNOWN', verificationDecision: 'REJECTED' })).toEqual({
      comparable: false,
      raisons: ['STATUT_SOLVEUR_SANS_PLAN_COMPARABLE', 'VERIFICATION_INDEPENDANTE_NON_ACCEPTEE'],
    })
    expect(comparabiliteResultatScenario({ solverStatus: 'INFEASIBLE', verificationDecision: 'REJECTED' }).comparable).toBe(false)
    expect(comparabiliteResultatScenario({ solverStatus: 'OPTIMAL', verificationDecision: 'REJECTED' })).toEqual({
      comparable: false,
      raisons: ['VERIFICATION_INDEPENDANTE_NON_ACCEPTEE'],
    })
  })
})
