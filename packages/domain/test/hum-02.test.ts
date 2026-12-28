import { describe, expect, it } from 'vitest'

import type { PhaseSeconds, PlanInput, PlanOperation, PlanSegment } from '../src/plan.js'
import { verifierPlan } from '../src/verificateur.js'
import { repartirPhasesOperation } from '../src/workforce.js'

const H = 3600
const POOL = 'equipe'

function phases(setup: number, run: number): PhaseSeconds {
  return { setup, startup: 0, run, unallocated: 0 }
}

function operation(id: string, slotId: string, durations: PhaseSeconds, setup: number, run: number): PlanOperation {
  return {
    id,
    orderId: `OF-${id}`,
    durationSeconds: durations.setup + durations.startup + durations.run + durations.unallocated,
    interruptible: true,
    minDelaySeconds: 0,
    slotIds: [slotId],
    setupSeconds: durations.setup,
    phaseDurations: durations,
    workforce: [{ poolId: POOL, count: run }],
    workforcePhases: [{ poolId: POOL, setup, startup: 0, run }],
    started: false,
    createdSeconds: 0,
  }
}

function segment(operationId: string, slotId: string, start: number, allocation: PhaseSeconds): PlanSegment {
  const duration = allocation.setup + allocation.startup + allocation.run + allocation.unallocated
  return { operationId, slotId, start, end: start + duration, phases: allocation }
}

function input(operations: PlanOperation[], segments: PlanSegment[], pools: PlanInput['workforcePools']): PlanInput {
  return {
    horizonSeconds: 6 * H,
    operations,
    slots: [...new Set(operations.flatMap(item => item.slotIds))].map(id => ({ id, windows: [{ start: 0, end: 6 * H }] })),
    segments,
    workforcePools: pools,
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: 0,
  }
}

describe('HUM-02 · phases et capacités locales du domaine', () => {
  it('libère le personnel à la fin du réglage pendant que la machine reste occupée', () => {
    const durations = phases(900, 2700)
    const operations = [
      operation('A', 'M1', durations, 1, 0),
      operation('B', 'M2', durations, 1, 0),
    ]
    const result = verifierPlan(input(operations, [
      segment('A', 'M1', 0, durations),
      segment('B', 'M2', 900, durations),
    ], [{ poolId: POOL, start: 0, end: 6 * H, headcount: 1 }]))
    expect(result.ok).toBe(true)
  })

  it('attend la fin de la marche lorsque celle-ci mobilise la même personne', () => {
    const durations = phases(900, 2700)
    const operations = [
      operation('A', 'M1', durations, 1, 1),
      operation('B', 'M2', durations, 1, 1),
    ]
    const result = verifierPlan(input(operations, [
      segment('A', 'M1', 0, durations),
      segment('B', 'M2', 900, durations),
    ], [{ poolId: POOL, start: 0, end: 6 * H, headcount: 1 }]))
    expect(result.violations).toContainEqual(expect.objectContaining({ code: 'WORKFORCE_CAPACITY', poolId: POOL }))
  })

  it('ne consomme pas la marche pendant un réglage autonome', () => {
    const durations = phases(900, 2700)
    const result = verifierPlan(input(
      [operation('A', 'M1', durations, 0, 1)],
      [segment('A', 'M1', 0, durations)],
      [{ poolId: POOL, start: 900, end: 6 * H, headcount: 1 }],
    ))
    expect(result.ok).toBe(true)
  })

  it('distingue un besoin explicitement nul d’un calendrier incomplet', () => {
    const durations = phases(0, H)
    const zero = operation('A', 'M1', durations, 0, 0)
    expect(verifierPlan(input([zero], [segment('A', 'M1', 0, durations)], [])).ok).toBe(true)

    const positif = operation('B', 'M1', durations, 0, 1)
    const unknown = verifierPlan(input([positif], [segment('B', 'M1', 0, durations)], []))
    expect(unknown.violations).toContainEqual(expect.objectContaining({ code: 'WORKFORCE_UNKNOWN', poolId: POOL }))

    const knownZero = verifierPlan(input([positif], [segment('B', 'M1', 0, durations)], [
      { poolId: POOL, start: 0, end: 6 * H, headcount: 0 },
    ]))
    expect(knownZero.violations).toContainEqual(expect.objectContaining({ code: 'WORKFORCE_CAPACITY', poolId: POOL }))
  })

  it('refuse une répartition de phase absente pour un besoin positif', () => {
    const durations = phases(0, H)
    const result = verifierPlan(input(
      [operation('A', 'M1', durations, 0, 1)],
      [{ operationId: 'A', slotId: 'M1', start: 0, end: H }],
      [{ poolId: POOL, start: 0, end: 6 * H, headcount: 1 }],
    ))
    expect(result.violations).toContainEqual(expect.objectContaining({ code: 'WORKFORCE_UNKNOWN', operationId: 'A' }))
  })

  it('ne remet jamais un besoin agrégé positif sur tout le segment', () => {
    const durations = phases(900, 2700)
    const aggregateOnly = {
      ...operation('A', 'M1', durations, 0, 1),
      phaseDurations: undefined,
      workforcePhases: undefined,
    }
    const result = verifierPlan(input(
      [aggregateOnly],
      [segment('A', 'M1', 0, durations)],
      [{ poolId: POOL, start: 0, end: 6 * H, headcount: 1 }],
    ))
    expect(result.violations).toContainEqual(expect.objectContaining({ code: 'WORKFORCE_UNKNOWN', operationId: 'A' }))
    expect(result.violations).not.toContainEqual(expect.objectContaining({ code: 'WORKFORCE_CAPACITY' }))

    const zeroWithoutVector = {
      ...operation('B', 'M1', durations, 0, 0),
      phaseDurations: undefined,
      workforcePhases: undefined,
    }
    expect(verifierPlan(input(
      [zeroWithoutVector],
      [{ operationId: 'B', slotId: 'M1', start: 0, end: H }],
      [],
    )).ok).toBe(true)
  })

  it('refuse les plages ambiguës et une surconsommation d’une seconde', () => {
    const durations = phases(0, H)
    const operations = [operation('A', 'M1', durations, 0, 1), operation('B', 'M2', durations, 0, 1)]
    const segments = [segment('A', 'M1', 0, durations), segment('B', 'M2', H - 1, durations)]
    const pools = [
      { poolId: POOL, start: 0, end: H, headcount: 1 },
      { poolId: POOL, start: H, end: 2 * H, headcount: 1 },
    ]
    const result = verifierPlan(input(operations, segments, pools))
    expect(result.violations).toContainEqual(expect.objectContaining({ code: 'WORKFORCE_CAPACITY', poolId: POOL }))

    const ambiguous = verifierPlan(input(operations, segments, [
      { poolId: POOL, start: 0, end: H + 1, headcount: 1 },
      { poolId: POOL, start: H, end: 2 * H, headcount: 2 },
    ]))
    expect(ambiguous.violations).toContainEqual(expect.objectContaining({ code: 'WORKFORCE_UNKNOWN', poolId: POOL }))
  })

  it('accepte uniquement le réglage recalculé par le voisin dans la durée totale', () => {
    const base = phases(900, 2700)
    const operationA = { ...operation('A', 'M1', base, 1, 0), setupKey: 'SERIE-B' }
    const alloue = phases(1800, 2700)
    const result = verifierPlan(input(
      [operationA],
      [segment('A', 'M1', 0, alloue)],
      [{ poolId: POOL, start: 0, end: 6 * H, headcount: 1 }],
    ))
    expect(result.ok).toBe(true)

    const marcheModifiee = verifierPlan(input(
      [operationA],
      [segment('A', 'M1', 0, phases(1800, 2600))],
      [{ poolId: POOL, start: 0, end: 6 * H, headcount: 1 }],
    ))
    expect(marcheModifiee.violations).toContainEqual(expect.objectContaining({ code: 'SEGMENT_INVALIDE', operationId: 'A' }))
  })

  it('répartit une affectation initiale depuis les durées réelles sans défaut inventé', () => {
    const durations = phases(900, 2700)
    const result = repartirPhasesOperation(
      operation('A', 'M1', durations, 1, 0),
      [{ operationId: 'A', slotId: 'M1', start: 0, end: 3600 }],
    )
    expect(result).toEqual({
      ok: true,
      segments: [{ operationId: 'A', slotId: 'M1', start: 0, end: 3600, phases: durations }],
    })
  })
})
