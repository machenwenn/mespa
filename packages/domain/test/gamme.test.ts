import { describe, expect, it } from 'vitest'

import { chargeEtapeGamme, validerDefinitionGamme, type EtapeGamme } from '../src/gamme.js'
import type { PlanOperation } from '../src/plan.js'
import { verifierPlan } from '../src/verificateur.js'

function etape(code: string, position: number, rawTimeSeconds: number, predecessors: EtapeGamme['predecessors'] = []): EtapeGamme {
  return {
    code,
    position,
    quantityReference: 1,
    quantityUnit: 'piece',
    rawTimeSeconds,
    rawTimeUnit: 'second',
    setupSeconds: 0,
    startupSeconds: 0,
    efficiencyRatio: 1,
    efficiencyUnit: 'ratio',
    interruptible: false,
    pauseRule: 'AUCUNE',
    slotIds: ['slot-1'],
    workforce: [],
    predecessors,
  }
}

function operation(id: string, partiel: Partial<PlanOperation> = {}): PlanOperation {
  return {
    id,
    orderId: 'of-1',
    durationSeconds: 3_600,
    interruptible: false,
    minDelaySeconds: 0,
    slotIds: ['slot-1'],
    setupSeconds: 0,
    workforce: [],
    started: false,
    createdSeconds: 0,
    ...partiel,
  }
}

describe('GAM-02 · définition et charge des gammes', () => {
  it('calcule indépendamment 39 600 s pour quatre étapes de 2 h, 5 h, 1 h et 3 h', () => {
    const steps = [
      etape('OP-10', 1, 7_200),
      etape('OP-20', 2, 18_000, [{ code: 'OP-10', delaySeconds: 0, delayUnit: 'second' }]),
      etape('OP-30', 3, 3_600, [{ code: 'OP-20', delaySeconds: 0, delayUnit: 'second' }]),
      etape('OP-40', 4, 10_800, [{ code: 'OP-30', delaySeconds: 0, delayUnit: 'second' }]),
    ]
    expect(validerDefinitionGamme({ unit: 'piece', steps })).toEqual([])
    expect(steps.reduce((total, step) => total + Number(chargeEtapeGamme(1, step)), 0)).toBe(39_600)
  })

  it('refuse cycle, référence orpheline, unité inconnue, intervalle incohérent et étape sans slot', () => {
    const cycle = [
      etape('A', 1, 1, [{ code: 'B', delaySeconds: 0, delayUnit: 'second' }]),
      etape('B', 2, 1, [{ code: 'A', delaySeconds: 0, delayUnit: 'second' }]),
    ]
    const diagnosticsCycle = validerDefinitionGamme({ unit: 'piece', steps: cycle })
    expect(diagnosticsCycle.map(diagnostic => diagnostic.code)).toContain('CYCLE_DETECTED')
    expect(diagnosticsCycle.find(diagnostic => diagnostic.code === 'CYCLE_DETECTED')?.detail).toMatch(/A → B → A|B → A → B/)
    expect(validerDefinitionGamme({
      unit: 'piece',
      steps: [etape('A', 1, 1, [{ code: 'ABSENT', delaySeconds: 0, delayUnit: 'second' }])],
    }).map(diagnostic => diagnostic.code)).toContain('REFERENCE_UNKNOWN')
    expect(validerDefinitionGamme({
      unit: 'piece',
      steps: [{ ...etape('A', 1, 1), quantityUnit: 'kg' }],
    }).map(diagnostic => diagnostic.code)).toContain('UNIT_UNKNOWN')
    expect(validerDefinitionGamme({
      unit: 'piece',
      validFrom: new Date('2027-01-12T00:00:00Z'),
      validTo: new Date('2027-01-11T00:00:00Z'),
      steps: [etape('A', 1, 1)],
    }).map(diagnostic => diagnostic.code)).toContain('INTERVAL_INVALID')
    expect(validerDefinitionGamme({
      unit: 'piece',
      steps: [{ ...etape('A', 1, 1), slotIds: [] }],
    }).map(diagnostic => diagnostic.code)).toContain('STEP_INCOMPLETE')
    expect(validerDefinitionGamme({
      unit: 'piece',
      steps: [{ ...etape('A', 1, 1), slotIds: [], groupIds: ['groupe-1'] }],
    })).toEqual([])
    expect(validerDefinitionGamme({
      unit: 'piece',
      steps: [{ ...etape('A', 1, 1), slotIds: [], groupIds: ['groupe-1', 'groupe-1'] }],
    }).map(diagnostic => diagnostic.code)).toContain('STEP_INCOMPLETE')
  })

  it('borne le successeur à 12 h avec deux prédécesseurs terminés et leurs délais', () => {
    const successor = operation('C', {
      predecessors: [
        { id: 'A', minDelaySeconds: 7_200, completedEndSeconds: 36_000 },
        { id: 'B', minDelaySeconds: 900, completedEndSeconds: 39_600 },
      ],
      earliestStartSeconds: 43_200,
    })
    const input = {
      horizonSeconds: 86_400,
      operations: [operation('A'), operation('B'), successor],
      slots: [{ id: 'slot-1', windows: [{ start: 0, end: 86_400 }] }],
      workforcePools: [],
      zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
      nowSeconds: 0,
    }
    const tropTot = verifierPlan({
      ...input,
      segments: [{ operationId: 'C', slotId: 'slot-1', start: 41_400, end: 45_000 }],
    })
    expect(tropTot.violations.map(violation => violation.code)).toContain('PREDECESSOR_NOT_SCHEDULABLE')
    const valide = verifierPlan({
      ...input,
      segments: [{ operationId: 'C', slotId: 'slot-1', start: 43_200, end: 46_800 }],
    })
    expect(valide.ok).toBe(true)
  })
})
