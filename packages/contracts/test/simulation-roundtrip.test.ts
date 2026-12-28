// Aller-retour d'une simulation : entrée validée, empreinte canonique stable,
// sortie validée et re-sérialisée sans perte.

import { describe, expect, it } from 'vitest'

import { canonicalize, fingerprint, SimulationInput, SimulationOutput } from '../src/index.js'
import { exempleSimulationInput } from './fixtures.js'

function sortieExemple(entree: SimulationInput) {
  return SimulationOutput.parse({
    schemaVersion: 1,
    simulationId: '99999999-9999-4999-8999-99999999990a',
    jobId: '99999999-9999-4999-8999-99999999990b',
    inputId: entree.inputId,
    correlationId: entree.correlationId,
    cycle: 'DRAFT',
    solverStatus: 'OPTIMAL',
    segments: [
      {
        operationId: '66666666-6666-4666-8666-666666666666',
        slotId: '77777777-7777-4777-8777-777777777777',
        startAt: '2027-01-11T08:00:00+01:00',
        endAt: '2027-01-11T09:30:00+01:00',
      },
    ],
    unplaced: [],
    indicators: {
      incompleteOrders: 0,
      weightedTardinessSeconds: 0,
      maxTardinessSeconds: 0,
      lateUrgentOrders: 0,
      movedOperations: 1,
      absoluteShiftSeconds: 0,
      setupCount: 1,
      setupSeconds: 1800,
      peakHeadcount: 1,
      elapsedSeconds: 0.005,
      optimalityGap: 0,
    },
    objective: [{ name: 'weightedTardiness', weight: 1, value: 0 }],
    optimalityGap: 0,
    engine: entree.engine,
    createdAt: '2027-01-11T08:00:01+01:00',
  })
}

describe('aller-retour d’une simulation', () => {
  it('valide l’entrée, empreinte la sérialisation canonique et revalide la sortie', () => {
    const entree = SimulationInput.parse(exempleSimulationInput())

    // L'empreinte est calculée sur la sérialisation canonique (REQ-APS-001).
    const empreinte = fingerprint(entree)
    expect(empreinte).toMatch(/^[0-9a-f]{64}$/)
    expect(empreinte).toBe(fingerprint(JSON.parse(canonicalize(entree))))

    const sortie = sortieExemple(entree)
    const clone = SimulationOutput.parse(JSON.parse(JSON.stringify(sortie)))
    expect(clone).toEqual(sortie)
    expect(clone.inputId).toBe(entree.inputId)
  })

  it('refuse une opération non placée sans raison exploitable', () => {
    const entree = SimulationInput.parse(exempleSimulationInput())
    const base = sortieExemple(entree)
    expect(() =>
      SimulationOutput.parse({
        ...base,
        segments: [],
        unplaced: [{ operationId: '66666666-6666-4666-8666-666666666666', reasons: [] }],
      }),
    ).toThrow()
  })

  it('conserve graine, fils et budget de la photographie', () => {
    const entree = SimulationInput.parse(exempleSimulationInput())
    expect(entree.parameters.seed).toBe(42)
    expect(entree.parameters.threads).toBe(1)
    expect(entree.parameters.timeBudgetSeconds).toBe(60)
  })

  it('valide les conversions et l’avancement horodaté ajoutés par CHG-02', () => {
    const brut = exempleSimulationInput()
    brut.quantityConversions = [{ fromUnit: 'kg', toUnit: 'piece', factor: 10 }]
    brut.operations[0]!.derivedRunSeconds = 7200
    brut.operations[0]!.started = true
    brut.operations[0]!.progress = {
      conformingQuantity: 5,
      completedPhases: ['setup'],
      validatedRemainingSeconds: 900,
      validatedAt: '2027-01-11T08:30:00+01:00',
      occupied: true,
      occupancyCertain: true,
      workStartedAt: '2027-01-11T08:00:00+01:00',
      openWindows: [{ from: '2027-01-11T08:00:00+01:00', to: '2027-01-11T17:00:00+01:00' }],
    }
    const entree = SimulationInput.parse(brut)
    expect(entree.quantityConversions?.[0]?.factor).toBe(10)
    expect(entree.operations[0]?.progress?.validatedRemainingSeconds).toBe(900)
    expect(entree.operations[0]?.derivedRunSeconds).toBe(7200)
  })

  it('reste lisible sans les champs additifs de CHG-02', () => {
    const brut = exempleSimulationInput()
    delete brut.operations[0]!.quantityReferenceUnit
    delete brut.engine.chargeRule
    const entree = SimulationInput.parse(brut)
    expect(entree.operations[0]?.quantityReferenceUnit).toBeUndefined()
    expect(entree.operations[0]?.progress).toBeUndefined()
    expect(entree.quantityConversions).toBeUndefined()
    expect(entree.engine.chargeRule).toBeUndefined()
  })
})
