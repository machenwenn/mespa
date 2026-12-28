import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_OBJECTIVE_LEVELS, DEFAULT_PRIORITY_CRITERIA } from '../packages/contracts/dist/index.js'
import { construireCasSolveur } from '../apps/worker/dist/simulation.js'
import { resoudre } from '../solver/adapter/dist/index.js'

const REF = '2027-01-11T08:00:00Z'
const SECTION = '33333333-3333-4333-8333-333333333333'
const POOL = '88888888-8888-4888-8888-888888888888'
const uuid = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`
const iso = seconds => new Date(Date.parse(REF) + seconds * 1000).toISOString()

function entreeCapacitesVariable() {
  const workOrders = Array.from({ length: 7 }, (_, index) => ({
    id: uuid(index + 1),
    sectionId: SECTION,
    state: 'RELEASED',
    quantity: 1,
    unit: 'piece',
    createdAt: REF,
    selected: true,
    snapshotId: uuid(index + 11),
    routingId: uuid(index + 21),
    routingVersion: 1,
    releasedAt: REF,
  }))
  return {
    schemaVersion: 1,
    snapshotVersion: 2,
    inputId: uuid(101),
    correlationId: uuid(102),
    referenceDate: REF,
    timezone: 'UTC',
    horizonSeconds: 10_800,
    sourceRevision: { planVersion: 0, planVersionId: null },
    activeSegments: [],
    externalCommitments: [],
    externalBounds: [],
    setupRules: [],
    diagnostics: [],
    scenarioDiff: { baseBusinessFingerprint: '0'.repeat(64), changes: [] },
    sections: [{
      id: SECTION,
      code: 'MICRO-HUM-02',
      profileId: SECTION,
      profileVersion: 1,
      priorities: DEFAULT_PRIORITY_CRITERIA.map(criterion => ({ ...criterion })),
      zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
    }],
    workOrders,
    operations: workOrders.map((order, index) => ({
      id: uuid(index + 31),
      orderId: order.id,
      label: `Tâche ${index + 1}`,
      phaseDurations: { setup: 0, startup: 0, run: 3600 },
      quantityReference: 1,
      quantityReferenceUnit: 'piece',
      rawTimeSeconds: 3600,
      efficiencyRatio: 1,
      derivedRunSeconds: 3600,
      interruptible: false,
      earliestStart: REF,
      eligibleSlotIds: [uuid(index + 41)],
      workforceNeeds: [{ poolId: POOL, setup: 0, startup: 0, run: 2 }],
      started: false,
      predecessors: [],
      minDelaySeconds: 0,
    })),
    resources: workOrders.map((order, index) => ({
      id: uuid(index + 51),
      sectionId: SECTION,
      code: `M${index + 1}`,
      slots: [{
        id: uuid(index + 41),
        label: `Slot ${index + 1}`,
        initialSetupKey: null,
        windows: [{ from: REF, to: iso(10_800) }],
      }],
    })),
    calendars: [],
    workforcePools: [{
      id: POOL,
      sectionId: SECTION,
      code: 'EQUIPE-8-5-2',
      windows: [
        { from: iso(0), to: iso(3600), headcount: 8 },
        { from: iso(3600), to: iso(7200), headcount: 5 },
        { from: iso(7200), to: iso(10_800), headcount: 2 },
      ],
    }],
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

test('HUM-02 · les plafonds 8, 5 et 2 restent locaux via le worker et CP-SAT', async () => {
  const entree = entreeCapacitesVariable()
  const cas = construireCasSolveur(entree)
  assert.deepEqual(cas.unsupportedConstraints, [])
  assert.deepEqual(cas.workforcePools.map(window => window.headcount), [8, 5, 2])
  const sortie = await resoudre(cas, { budgetSeconds: 10, threads: 1, seed: 42 })
  assert.equal(sortie.ok, true, sortie.ok ? undefined : sortie.detail)
  if (!sortie.ok) return
  assert.equal(sortie.resultat.status, 'OPTIMAL')
  assert.equal(sortie.resultat.verified, true)
  assert.equal(sortie.resultat.complete, true)
  assert.deepEqual(sortie.resultat.operationStates.map(state => state.firstStart).sort((a, b) => a - b), [0, 0, 0, 0, 3600, 3600, 7200])
  const groupe = sortie.resultat.workforce.find(group => group.poolId === POOL)
  assert.ok(groupe)
  const attendu = [
    { start: 0, end: 3600, capacite: 8, demande: 8 },
    { start: 3600, end: 7200, capacite: 5, demande: 4 },
    { start: 7200, end: 10_800, capacite: 2, demande: 2 },
  ]
  const tableau = attendu.map(plage => {
    const observe = groupe.intervals.find(interval => interval.start === plage.start && interval.end === plage.end)
    assert.ok(observe)
    assert.equal(observe.available, plage.capacite)
    assert.equal(observe.demand, plage.demande)
    assert.equal(observe.deficit, 0)
    return {
      plage: `[${plage.start}, ${plage.end}[`,
      capaciteAttendue: plage.capacite,
      capaciteObservee: observe.available,
      demandeAttendue: plage.demande,
      demandeObservee: observe.demand,
      occupationDejaEngagee: observe.committed,
      deficit: observe.deficit,
    }
  })
  assert.equal(groupe.peak, 8)
  console.log(JSON.stringify({ tableauCapacites: tableau, segments: sortie.resultat.segments }, null, 2))
})
