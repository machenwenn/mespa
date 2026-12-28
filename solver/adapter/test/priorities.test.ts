import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  FORMAT_INDUSTRIEL,
  resoudre,
  verifierResultatIndustriel,
  type CasIndustriel,
  type OperationIndustrielle,
  type SegmentFixeCas,
} from '../src/index.js'

const python = process.env.MESPA_PYTHON ?? (process.platform === 'win32'
  ? join(fileURLToPath(new URL('../../prototype/.venv/Scripts/python.exe', import.meta.url)))
  : join(fileURLToPath(new URL('../../prototype/.venv/bin/python', import.meta.url))))
const solveurDispo = spawnSync(python, ['-c', 'import ortools'], { stdio: 'ignore' }).status === 0
const avecSolveur = describe.skipIf(!solveurDispo)

const LEVELS = [
  { name: 'incompleteOrders', weight: 1 },
  { name: 'weightedTardiness', weight: 1 },
  { name: 'limitedMoves', weight: 1 },
  { name: 'setupCost', weight: 1 },
  { name: 'makespan', weight: 1 },
]

function reference(operationId: string, orderId: string, slotId: string, start: number, end: number): SegmentFixeCas {
  return {
    operationId,
    orderId,
    slotId,
    resourceId: `R-${slotId}`,
    start,
    end,
    setupSeconds: 0,
    phases: { setup: 0, startup: 0, run: end - start, unallocated: 0 },
  }
}

function operation(
  id: string,
  orderId: string,
  slots: string[],
  options: Partial<OperationIndustrielle> = {},
): OperationIndustrielle {
  const references = options.referenceSegments ?? []
  const duration = references.length > 0
    ? references.reduce((sum, segment) => sum + segment.end - segment.start, 0)
    : 3600
  return {
    id,
    orderId,
    durationSeconds: duration,
    release: 0,
    due: null,
    weight: 1,
    priorityClass: 'standard',
    priorityClassRank: 99,
    referenceSegments: references,
    interruptible: false,
    eligibleSlotIds: slots,
    phases: { setup: 0, startup: 0, run: duration, unallocated: 0 },
    predecessors: [],
    started: false,
    fixedRequired: false,
    fixedSegments: [],
    workforceNeeds: [],
    ...options,
  }
}

function cas(operations: OperationIndustrielle[], horizon = 400_000): CasIndustriel {
  return {
    format: FORMAT_INDUSTRIEL,
    caseId: 'PRI-02-ADAPTER',
    unit: 'second',
    horizon,
    slots: [
      { id: 'M1', resourceId: 'R-M1', initialSetupKey: null, windows: [{ start: 0, end: horizon }] },
      { id: 'M2', resourceId: 'R-M2', initialSetupKey: null, windows: [{ start: 0, end: horizon }] },
    ],
    operations,
    reservations: [],
    setupRules: [],
    workforcePools: [],
    parameters: { seed: 42, threads: 1, timeBudgetSeconds: 10, objective: { levels: LEVELS } },
    allowPartial: true,
    engagementAllowed: false,
    unsupportedConstraints: [],
  }
}

avecSolveur('PRI-02 · adaptateur et vérification indépendante', () => {
  it('place la classe urgente avant la classe standard et compte les OF incomplets', async () => {
    const input = cas([
      operation('A-URGENT', 'OF-A', ['M1'], { weight: 100, due: 0, priorityClass: 'urgency', priorityClassRank: 3 }),
      operation('B-ANCIEN', 'OF-B', ['M1'], { weight: 1, due: 0 }),
    ], 3600)
    input.slots = [input.slots[0]!]
    const output = await resoudre(input, { budgetSeconds: 10, threads: 1, seed: 42 })
    expect(output.ok).toBe(true)
    if (!output.ok) return
    const states = Object.fromEntries(output.resultat.operationStates.map(state => [state.operationId, state.placed]))
    expect(states).toEqual({ 'A-URGENT': true, 'B-ANCIEN': false })
    expect(output.resultat.objective.map(level => level.name)).toEqual(['incompleteOrders', 'incompleteOrders', ...LEVELS.slice(1).map(level => level.name)])
    expect(output.resultat.objective.slice(0, 2).map(level => level.value)).toEqual([0, 1])
    expect(output.resultat.status).toBe('OPTIMAL')
    expect(output.resultat.verified).toBe(true)
  }, 60_000)

  it('quantifie le changement de slot et conserve le plan stable à retard égal', async () => {
    const zones = { frozenUntilSeconds: 0, limitedUntilSeconds: 7200 }
    const ref = reference('A', 'OF-A', 'M1', 0, 3600)
    const input = cas([
      operation('A', 'OF-A', ['M1', 'M2'], { referenceSegments: [ref], zones }),
      operation('B', 'OF-B', ['M1'], { weight: 100, due: 0, zones }),
    ], 7200)
    const output = await resoudre(input, { budgetSeconds: 10 })
    expect(output.ok).toBe(true)
    if (!output.ok) return
    const states = new Map(output.resultat.operationStates.map(state => [state.operationId, state]))
    expect(states.get('A')).toMatchObject({ slotId: 'M2', firstStart: 0 })
    expect(states.get('B')).toMatchObject({ slotId: 'M1', firstStart: 0 })
    expect(output.resultat.stability.find(item => item.operationId === 'A')).toMatchObject({
      slotPenalty: 10,
      shiftPenalty: 0,
      totalPenalty: 11,
    })
  }, 60_000)

  it('fige une référence qui touche le gel et rejette sa modification injectée', async () => {
    const ref = reference('A', 'OF-A', 'M1', 86_399, 89_999)
    const input = cas([operation('A', 'OF-A', ['M1'], {
      referenceSegments: [ref],
      zones: { frozenUntilSeconds: 86_400, limitedUntilSeconds: 259_200 },
    })])
    const output = await resoudre(input, { budgetSeconds: 10 })
    expect(output.ok).toBe(true)
    if (!output.ok) return
    expect(output.resultat.segments[0]).toMatchObject({ start: 86_399, end: 89_999, fixed: true })
    const collision = structuredClone(output.resultat)
    collision.segments[0]!.start = 86_000
    collision.segments[0]!.end = 89_600
    collision.operationStates[0]!.firstStart = 86_000
    collision.operationStates[0]!.realEnd = 89_600
    const violations = verifierResultatIndustriel(input, collision).join(' | ')
    expect(violations).toMatch(/FROZEN_WINDOW|segments fixes modifiés|stabilité/)
  }, 60_000)

  it('retourne UNKNOWN sans solution et aucune valeur inventée', async () => {
    const input = cas([operation('A', 'OF-A', ['M1'])], 3600)
    input.slots = [input.slots[0]!]
    input.parameters.deterministicTimeBudget = 0.000001
    const output = await resoudre(input, { budgetSeconds: 10 })
    expect(output.ok).toBe(true)
    if (!output.ok) return
    expect(output.resultat.status).toBe('UNKNOWN')
    expect(output.resultat.levelReached).toBe(0)
    expect(output.resultat.segments).toHaveLength(0)
    expect(output.resultat.objective.every(level => level.value === null)).toBe(true)
  }, 60_000)

  it('retourne FEASIBLE avec solution sans preuve globale sur la dernière passe', async () => {
    const input = cas(Array.from({ length: 7 }, (_, index) => operation(`T${index + 1}`, `OF-${index + 1}`, [`M${index + 1}`], {
      workforceNeeds: [{ poolId: 'P', setup: 0, startup: 0, run: 2 }],
    })), 10_800)
    input.slots = Array.from({ length: 7 }, (_, index) => ({
      id: `M${index + 1}`,
      resourceId: `R-M${index + 1}`,
      initialSetupKey: null,
      windows: [{ start: 0, end: 10_800 }],
    }))
    input.workforcePools = [
      { poolId: 'P', start: 0, end: 3600, headcount: 8 },
      { poolId: 'P', start: 3600, end: 7200, headcount: 5 },
      { poolId: 'P', start: 7200, end: 10_800, headcount: 2 },
    ]
    input.parameters.deterministicTimeBudget = 0.0001
    input.allowPartial = false
    const output = await resoudre(input, { budgetSeconds: 20 })
    expect(output.ok).toBe(true)
    if (!output.ok) return
    expect(output.resultat.status).toBe('FEASIBLE')
    expect(output.resultat.segments).toHaveLength(7)
    expect(output.resultat.objective.at(-1)?.status).toBe('FEASIBLE')
    expect(output.resultat.objective.slice(0, -1).every(level => level.status === 'OPTIMAL')).toBe(true)
  }, 60_000)
})
