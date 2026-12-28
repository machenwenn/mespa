import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  chargerCas,
  FORMAT_INDUSTRIEL,
  resoudre,
  verifierResultatIndustriel,
  type CasIndustriel,
} from '../src/index.js'

const python = process.env.MESPA_PYTHON ?? (process.platform === 'win32'
  ? join(fileURLToPath(new URL('../../prototype/.venv/Scripts/python.exe', import.meta.url)))
  : join(fileURLToPath(new URL('../../prototype/.venv/bin/python', import.meta.url))))
const solveurDispo = spawnSync(python, ['-c', 'import ortools'], { stdio: 'ignore' }).status === 0
const avecSolveur = describe.skipIf(!solveurDispo)

function casHum02(): CasIndustriel {
  return {
    format: FORMAT_INDUSTRIEL,
    caseId: 'HUM-02-ADAPTER',
    unit: 'second',
    horizon: 7200,
    slots: [
      { id: 'M1', resourceId: 'R1', initialSetupKey: null, windows: [{ start: 0, end: 7200 }] },
      { id: 'M2', resourceId: 'R2', initialSetupKey: null, windows: [{ start: 0, end: 7200 }] },
    ],
    operations: ['A', 'B'].map((id, index) => ({
      id,
      orderId: `OF-${id}`,
      durationSeconds: 3600,
      release: 0,
      due: null,
      weight: 1,
      interruptible: false,
      eligibleSlotIds: [`M${index + 1}`],
      phases: { setup: 900, startup: 0, run: 2700, unallocated: 0 },
      predecessors: [],
      started: false,
      fixedRequired: false,
      fixedSegments: [],
      workforceNeeds: [{ poolId: 'P', setup: 1, startup: 0, run: 0 }],
    })),
    reservations: [],
    setupRules: [],
    workforcePools: [{ poolId: 'P', start: 0, end: 7200, headcount: 1 }],
    parameters: { seed: 42, threads: 1, timeBudgetSeconds: 10, objective: {} },
    allowPartial: false,
    engagementAllowed: false,
    unsupportedConstraints: [],
  }
}

describe('HUM-02 · contrat industriel du personnel', () => {
  it('ne déclare plus les phases humainement modélisées comme non prises en charge', () => {
    const cas = chargerCas(casHum02())
    expect(cas.unsupportedConstraints).not.toContain('workforce-phases')
    expect(cas.operations[0]?.workforceNeeds[0]).toEqual({ poolId: 'P', setup: 1, startup: 0, run: 0 })
  })

  it('refuse les chevauchements de capacité ambigus', () => {
    const cas = casHum02()
    cas.workforcePools.push({ poolId: 'P', start: 3600, end: 10_800, headcount: 2 })
    expect(() => chargerCas(cas)).toThrow('chevauch')
  })

  it('accepte un besoin nul sans phases mais refuse une répartition incohérente', () => {
    const cas = casHum02()
    cas.reservations = [{
      operationId: 'EXTERNE', orderId: 'OF-EXTERNE', slotId: 'M1', resourceId: 'R1',
      start: 0, end: 3600, setupSeconds: 0, external: true,
      workforceNeeds: [{ poolId: 'P', setup: 0, startup: 0, run: 0 }],
    }]
    expect(() => chargerCas(cas)).not.toThrow()
    cas.reservations[0]!.phases = { setup: 0, startup: 0, run: 1, unallocated: 0 }
    expect(() => chargerCas(cas)).toThrow('répartition de phases')
  })
})

avecSolveur('HUM-02 · processus CP-SAT et vérification Node réels', () => {
  it('démarre le second réglage à la minute 15 avec une marche autonome', async () => {
    const sortie = await resoudre(casHum02(), { budgetSeconds: 10 })
    expect(sortie.ok).toBe(true)
    if (!sortie.ok) return
    const starts = sortie.resultat.operationStates.map(state => state.firstStart).sort((a, b) => (a ?? 0) - (b ?? 0))
    expect(starts).toEqual([0, 900])
    expect(sortie.resultat.complete).toBe(true)
    expect(sortie.resultat.workforce[0]).toMatchObject({ poolId: 'P', peak: 1 })
  }, 60_000)

  it('compte une réservation externe une seule fois dans le cumul et les explications', async () => {
    const cas = casHum02()
    cas.operations = [{
      ...cas.operations[0]!,
      durationSeconds: 3600,
      eligibleSlotIds: ['M2'],
      phases: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
      workforceNeeds: [{ poolId: 'P', setup: 0, startup: 0, run: 1 }],
    }]
    cas.reservations = [{
      operationId: 'EXTERNE',
      orderId: 'OF-EXTERNE',
      slotId: 'M1',
      resourceId: 'R1',
      start: 0,
      end: 3600,
      setupSeconds: 0,
      phases: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
      external: true,
      workforceNeeds: [{ poolId: 'P', setup: 0, startup: 0, run: 1 }],
    }]
    const sortie = await resoudre(cas, { budgetSeconds: 10 })
    expect(sortie.ok).toBe(true)
    if (!sortie.ok) return
    expect(sortie.resultat.operationStates[0]?.firstStart).toBe(3600)
    expect(sortie.resultat.reservations).toHaveLength(1)
    expect(sortie.resultat.workforce[0]?.intervals.map(interval => ({
      start: interval.start,
      demand: interval.demand,
      committed: interval.committed,
    }))).toEqual([
      { start: 0, demand: 1, committed: 1 },
      { start: 3600, demand: 1, committed: 0 },
    ])
  }, 60_000)

  it('rejette une surconsommation d’une seconde injectée dans le résultat', async () => {
    const cas = casHum02()
    cas.operations = cas.operations.map(operation => ({
      ...operation,
      phases: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
      workforceNeeds: [{ poolId: 'P', setup: 0, startup: 0, run: 1 }],
    }))
    const sortie = await resoudre(cas, { budgetSeconds: 10 })
    expect(sortie.ok).toBe(true)
    if (!sortie.ok) return
    const collision = structuredClone(sortie.resultat)
    const second = collision.operationStates.find(state => state.operationId === 'B')!
    second.firstStart = 3599
    second.realEnd = 7199
    const segment = collision.segments.find(item => item.operationId === 'B')!
    segment.start = 3599
    segment.end = 7199
    const violations = verifierResultatIndustriel(cas, collision)
    expect(violations.join(' | ')).toContain('WORKFORCE_CAPACITY')
  }, 60_000)
})
