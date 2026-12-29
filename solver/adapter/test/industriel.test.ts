import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { fingerprint } from '@mespa/contracts'

import {
  chargerCas,
  FORMAT_INDUSTRIEL,
  resoudre,
  verifierResultatIndustriel,
  type CasIndustriel,
} from '../src/index.js'

const SLOT_1 = '44444444-4444-4444-8444-444444444441'
const SLOT_2 = '44444444-4444-4444-8444-444444444442'
const RESOURCE_1 = '99999999-9999-4999-8999-999999999991'
const RESOURCE_2 = '99999999-9999-4999-8999-999999999992'
const OPERATION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OPERATION_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ORDER = '11111111-1111-4111-8111-111111111111'

const python = process.env.MESPA_PYTHON ?? (process.platform === 'win32'
  ? join(fileURLToPath(new URL('../../prototype/.venv/Scripts/python.exe', import.meta.url)))
  : join(fileURLToPath(new URL('../../prototype/.venv/bin/python', import.meta.url))))
const solveurDispo = spawnSync(python, ['-c', 'import ortools'], { stdio: 'ignore' }).status === 0
const avecSolveur = describe.skipIf(!solveurDispo)

function casIndustrial(): CasIndustriel {
  return {
    format: FORMAT_INDUSTRIEL,
    caseId: 'OPT-04-ADAPTER',
    unit: 'second',
    horizon: 21_600,
    slots: [
      { id: SLOT_1, resourceId: RESOURCE_1, initialSetupKey: null, windows: [{ start: 0, end: 21_600 }] },
      { id: SLOT_2, resourceId: RESOURCE_2, initialSetupKey: null, windows: [{ start: 3_600, end: 21_600 }] },
    ],
    operations: [{
      id: OPERATION,
      orderId: ORDER,
      durationSeconds: 3_600,
      release: 0,
      due: null,
      weight: 1,
      interruptible: false,
      eligibleSlotIds: [SLOT_2],
      phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
      predecessors: [],
      started: false,
      fixedRequired: false,
      fixedSegments: [],
      workforceNeeds: [],
    }],
    reservations: [],
    setupRules: [],
    workforcePools: [],
    parameters: { seed: 42, threads: 1, timeBudgetSeconds: 10, objective: {} },
    allowPartial: false,
    engagementAllowed: false,
    unsupportedConstraints: [],
  }
}

describe('OPT-04 · contrat industriel versionné', () => {
  it('refuse un format inconnu sans repli implicite', () => {
    const cas = { ...casIndustrial(), format: 'format-inconnu' }
    expect(() => chargerCas(cas as unknown as CasIndustriel)).toThrow('format industriel inattendu')
  })

  it('valide une amorce distincte des segments fixes et refuse son rattachement altéré', () => {
    const cas = casIndustrial()
    cas.operations[0]!.hintSegments = [{
      operationId: OPERATION,
      orderId: ORDER,
      slotId: SLOT_2,
      resourceId: RESOURCE_2,
      start: 7_200,
      end: 10_800,
      setupSeconds: 0,
      phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
    }]
    expect(chargerCas(cas).operations[0]?.fixedSegments).toEqual([])
    expect(chargerCas(cas).operations[0]?.hintSegments).toHaveLength(1)
    const invalid = casIndustrial()
    invalid.operations[0]!.hintSegments = [{ ...cas.operations[0]!.hintSegments[0]!, operationId: OPERATION_2 }]
    expect(() => chargerCas(invalid)).toThrow('segment d’amorce incohérent')
  })
})

avecSolveur('OPT-04 · processus Python industriel réel', () => {
  it('conserve le slot UUID, sa fermeture et les phases dans le résultat validé', async () => {
    const sortie = await resoudre(casIndustrial(), { budgetSeconds: 10, seed: 42, threads: 1 })
    expect(sortie.ok).toBe(true)
    if (!sortie.ok) return
    expect(sortie.resultat.status).toBe('OPTIMAL')
    expect(sortie.resultat.verified).toBe(true)
    expect(sortie.resultat.complete).toBe(true)
    expect(sortie.resultat.engageable).toBe(false)
    expect(sortie.resultat.segments).toHaveLength(1)
    expect(sortie.resultat.segments[0]).toMatchObject({
      operationId: OPERATION,
      orderId: ORDER,
      slotId: SLOT_2,
      resourceId: RESOURCE_2,
      start: 3_600,
      end: 7_200,
      phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
    })
  }, 60_000)

  it('utilise une amorce sans la transformer en contrainte de placement', async () => {
    const cas = casIndustrial()
    cas.operations[0]!.hintSegments = [{
      operationId: OPERATION,
      orderId: ORDER,
      slotId: SLOT_2,
      resourceId: RESOURCE_2,
      start: 7_200,
      end: 10_800,
      setupSeconds: 0,
      phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
    }]
    const sortie = await resoudre(cas, { budgetSeconds: 10, seed: 42, threads: 1, caseFingerprint: fingerprint(cas) })
    expect(sortie.ok).toBe(true)
    if (!sortie.ok) return
    expect(sortie.resultat.status).toBe('OPTIMAL')
    expect(sortie.resultat.segments[0]).toMatchObject({ start: 3_600, end: 7_200 })
  }, 60_000)

  it('retourne deux segments bornés pour une opération interruptible', async () => {
    const cas = casIndustrial()
    cas.slots = [{ id: SLOT_1, resourceId: RESOURCE_1, initialSetupKey: null, windows: [{ start: 0, end: 7_200 }, { start: 10_800, end: 21_600 }] }]
    cas.operations[0] = {
      ...cas.operations[0]!,
      durationSeconds: 10_800,
      interruptible: true,
      eligibleSlotIds: [SLOT_1],
      phases: { setup: 0, startup: 0, run: 10_800, unallocated: 0 },
    }
    const sortie = await resoudre(cas, { budgetSeconds: 10 })
    expect(sortie.ok).toBe(true)
    if (!sortie.ok) return
    expect(sortie.resultat.segments.map(segment => [segment.start, segment.end])).toEqual([[0, 7_200], [10_800, 14_400]])
    expect(sortie.resultat.segments.reduce((sum, segment) => sum + segment.end - segment.start, 0)).toBe(10_800)
  }, 60_000)

  it('rejette indépendamment une collision introduite dans le résultat', async () => {
    const cas = casIndustrial()
    cas.slots = [{ id: SLOT_1, resourceId: RESOURCE_1, initialSetupKey: null, windows: [{ start: 0, end: 7_200 }] }]
    cas.horizon = 7_200
    cas.operations[0] = { ...cas.operations[0]!, eligibleSlotIds: [SLOT_1] }
    cas.operations.push({
      ...cas.operations[0]!,
      id: OPERATION_2,
      orderId: ORDER,
    })
    const sortie = await resoudre(cas, { budgetSeconds: 10 })
    expect(sortie.ok).toBe(true)
    if (!sortie.ok) return
    const collision = {
      ...sortie.resultat,
      segments: sortie.resultat.segments.map((segment, index) => ({ ...segment, index, start: 0, end: 3_600 })),
    }
    expect(verifierResultatIndustriel(cas, collision).length).toBeGreaterThan(0)
  }, 60_000)

  it('utilise le réglage de base quand le voisin d’une réservation change', async () => {
    const cas = casIndustrial()
    cas.horizon = 7_200
    cas.slots = [{ id: SLOT_1, resourceId: RESOURCE_1, initialSetupKey: 'A', windows: [{ start: 0, end: 7_200 }] }]
    cas.operations[0] = { ...cas.operations[0]!, eligibleSlotIds: [SLOT_1], setupKey: 'B' }
    cas.reservations = [{
      operationId: OPERATION_2,
      orderId: ORDER,
      slotId: SLOT_1,
      resourceId: RESOURCE_1,
      start: 3_600,
      end: 7_200,
      setupKey: 'A',
      setupSeconds: 0,
      baseSetupSeconds: 60,
      external: false,
      workforceNeeds: [],
    }]
    const sortie = await resoudre(cas, { budgetSeconds: 10 })
    expect(sortie.ok).toBe(true)
    if (!sortie.ok) return
    expect(sortie.resultat.status).toBe('INFEASIBLE')
  }, 60_000)

  it('annule le processus isolé sur signal', async () => {
    const controller = new AbortController()
    const promesse = resoudre(casIndustrial(), { budgetSeconds: 30, signal: controller.signal })
    controller.abort()
    const sortie = await promesse
    expect(sortie).toMatchObject({ ok: false, statut: 'CANCELLED' })
  }, 60_000)
})
