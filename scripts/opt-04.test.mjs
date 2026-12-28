import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_OBJECTIVE_LEVELS, DEFAULT_PRIORITY_CRITERIA } from '../packages/contracts/dist/index.js'
import { resoudre } from '../solver/adapter/dist/index.js'
import { construireCasSolveur } from '../apps/worker/dist/simulation.js'

const REF = '2027-01-11T08:00:00Z'
const OF = '11111111-1111-4111-8111-111111111111'
const OPERATION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SECTION = '33333333-3333-4333-8333-333333333333'
const SLOT_1 = '44444444-4444-4444-8444-444444444441'
const SLOT_2 = '44444444-4444-4444-8444-444444444442'
const RESOURCE_1 = '99999999-9999-4999-8999-999999999991'
const RESOURCE_2 = '99999999-9999-4999-8999-999999999992'

function entreeMetier() {
  return {
    schemaVersion: 1,
    snapshotVersion: 2,
    inputId: '55555555-5555-4555-8555-555555555555',
    correlationId: '66666666-6666-4666-8666-666666666666',
    referenceDate: REF,
    timezone: 'UTC',
    horizonSeconds: 21_600,
    sourceRevision: { planVersion: 0, planVersionId: null },
    selection: [OF],
    activeSegments: [],
    externalCommitments: [],
    externalBounds: [],
    setupRules: [],
    diagnostics: [],
    scenarioDiff: { baseBusinessFingerprint: '0'.repeat(64), changes: [] },
    sections: [{
      id: SECTION,
      code: 'MICRO-OPT-04',
      profileId: SECTION,
      profileVersion: 1,
      priorities: DEFAULT_PRIORITY_CRITERIA.map(criterion => ({ ...criterion })),
      zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
    }],
    workOrders: [{
      id: OF,
      sectionId: SECTION,
      state: 'RELEASED',
      quantity: 1,
      unit: 'piece',
      createdAt: REF,
      selected: true,
      snapshotId: '77777777-7777-4777-8777-777777777771',
      routingId: '88888888-8888-4888-8888-888888888881',
      routingVersion: 1,
      releasedAt: REF,
    }],
    operations: [{
      id: OPERATION,
      orderId: OF,
      label: 'Opération eligible M2 uniquement',
      phaseDurations: { setup: 0, startup: 0, run: 3_600 },
      quantityReference: 1,
      quantityReferenceUnit: 'piece',
      rawTimeSeconds: 3_600,
      efficiencyRatio: 1,
      derivedRunSeconds: 3_600,
      interruptible: false,
      earliestStart: REF,
      eligibleSlotIds: [SLOT_2],
      workforceNeeds: [],
      started: false,
      predecessors: [],
      minDelaySeconds: 0,
    }],
    resources: [
      {
        id: RESOURCE_1,
        sectionId: SECTION,
        code: 'M1',
        slots: [{ id: SLOT_1, label: 'M1 libre', initialSetupKey: null, windows: [{ from: REF, to: '2027-01-11T14:00:00Z' }] }],
      },
      {
        id: RESOURCE_2,
        sectionId: SECTION,
        code: 'M2',
        slots: [{ id: SLOT_2, label: 'M2 fermée jusqu’à 9 h', initialSetupKey: null, windows: [{ from: '2027-01-11T09:00:00Z', to: '2027-01-11T14:00:00Z' }] }],
      },
    ],
    calendars: [],
    workforcePools: [],
    locks: [],
    planVersions: [],
    parameters: {
      seed: 42,
      threads: 1,
      timeBudgetSeconds: 10,
      objective: { levels: DEFAULT_OBJECTIVE_LEVELS.map(level => ({ ...level })) },
      hypotheses: [],
    },
    engine: { solver: 'ortools-cpsat', model: 'mespa-industrial-v1', profile: 'micro', chargeRule: 'CHG-02-rationnel-v1' },
  }
}

test('OPT-04 · la photographie métier impose M2 à 9 h dans le processus réel', async () => {
  const entree = entreeMetier()
  const cas = construireCasSolveur(entree)
  assert.equal(cas.format, 'mespa-industrial-v1')
  assert.equal(cas.machineCount, undefined)
  assert.deepEqual(cas.operations[0].eligibleSlotIds, [SLOT_2])
  assert.deepEqual(cas.slots.find(slot => slot.id === SLOT_2).windows, [{ start: 3_600, end: 21_600 }])
  assert.deepEqual(cas.unsupportedConstraints, [])

  const sortie = await resoudre(cas, { budgetSeconds: 10, threads: 1, seed: 42 })
  assert.equal(sortie.ok, true, sortie.ok ? undefined : sortie.detail)
  if (!sortie.ok) return
  assert.equal(sortie.resultat.status, 'OPTIMAL')
  assert.equal(sortie.resultat.verified, true)
  assert.equal(sortie.resultat.complete, true)
  assert.equal(sortie.resultat.engageable, false)
  assert.equal(sortie.resultat.segments.length, 1)
  assert.deepEqual(sortie.resultat.segments[0], {
    index: 0,
    operationId: OPERATION,
    orderId: OF,
    slotId: SLOT_2,
    resourceId: RESOURCE_2,
    start: 3_600,
    end: 7_200,
    phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
    fixed: false,
  })
  console.log(JSON.stringify({
    entreeMetier: entree,
    jsonTransmis: cas,
    segmentsRetournes: sortie.resultat.segments,
    chronologie: '08:00 référence ; M1 libre mais inéligible ; M2 fermée ; 09:00–10:00 opération A sur M2',
  }))
})

test('OPT-04 · une panne déplace réellement le placement de 9 h à 10 h', async () => {
  const entree = entreeMetier()
  entree.parameters.hypotheses = [{
    id: '12121212-1212-4121-8121-121212121211',
    kind: 'breakdown',
    label: 'Panne M2',
    detail: 'Indisponibilité fictive de 9 h à 10 h',
    resourceId: RESOURCE_2,
    startAt: '2027-01-11T09:00:00Z',
    endAt: '2027-01-11T10:00:00Z',
  }]
  const cas = construireCasSolveur(entree)
  assert.deepEqual(cas.slots.find(slot => slot.id === SLOT_2).windows, [{ start: 7_200, end: 21_600 }])
  const sortie = await resoudre(cas, { budgetSeconds: 10 })
  assert.equal(sortie.ok, true, sortie.ok ? undefined : sortie.detail)
  if (!sortie.ok) return
  assert.equal(sortie.resultat.segments[0].start, 7_200)
  assert.equal(sortie.resultat.segments[0].end, 10_800)
  assert.equal(sortie.resultat.segments[0].slotId, SLOT_2)
})

test('OPT-04 · des heures supplémentaires ouvrent une fenêtre continue de deux heures', async () => {
  const entree = entreeMetier()
  entree.operations[0].phaseDurations.run = 7_200
  entree.operations[0].rawTimeSeconds = 7_200
  entree.operations[0].derivedRunSeconds = 7_200
  entree.resources[1].slots[0].windows = [{ from: '2027-01-11T09:00:00Z', to: '2027-01-11T10:00:00Z' }]
  entree.parameters.hypotheses = [{
    id: '12121212-1212-4121-8121-121212121212',
    kind: 'overtime',
    label: 'Heures supplémentaires M2',
    detail: 'Ouverture fictive de 10 h à 12 h',
    resourceId: RESOURCE_2,
    startAt: '2027-01-11T10:00:00Z',
    endAt: '2027-01-11T12:00:00Z',
  }]
  const cas = construireCasSolveur(entree)
  assert.deepEqual(cas.slots.find(slot => slot.id === SLOT_2).windows, [{ start: 3_600, end: 14_400 }])
  const sortie = await resoudre(cas, { budgetSeconds: 10 })
  assert.equal(sortie.ok, true, sortie.ok ? undefined : sortie.detail)
  if (!sortie.ok) return
  assert.equal(sortie.resultat.segments.length, 1)
  assert.equal(sortie.resultat.segments[0].start, 3_600)
  assert.equal(sortie.resultat.segments[0].end, 10_800)
  assert.equal(sortie.resultat.segments[0].phases.run, 7_200)
})
