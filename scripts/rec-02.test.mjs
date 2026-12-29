import assert from 'node:assert/strict'
import test from 'node:test'

import { SimulationInput } from '../packages/contracts/dist/index.js'
import {
  comparerIndicateursDetaille,
  comparerOperations,
  calculerIndicateurs,
  construireReference,
  verifierPlan,
} from '../packages/domain/dist/index.js'
import { contexteDomainDepuisPhotographie } from '../packages/persistence/dist/index.js'
import { construireCasSolveur } from '../apps/worker/dist/simulation.js'
import { buildOriginalContext, buildPlanInput } from '../packages/domain/dist/verification-shared.js'
import { createRec02Input } from './rec-02.mjs'

test('REC-02 · deux journées synthétiques explicites et identiques pour les deux plans', () => {
  for (const dayIndex of [0, 1]) {
    const input = SimulationInput.parse(createRec02Input(dayIndex))
    assert.equal(input.operations.length, 5)
    assert.equal(input.workOrders.length, 3)
    assert.equal(input.sourceRevision.planVersion, 0)
    assert.equal(input.activeSegments.length, 0)
    assert.equal(input.planVersions.length, 0)
    assert.equal(input.workOrders.filter(order => order.urgency?.declared).length, 1)
    assert.ok(input.workforcePools[0].windows.some(window => window.headcount === 0))
    assert.deepEqual([...new Set(input.operations.map(operation => operation.setupKey))].sort(), ['FAM-A', 'FAM-B'])
    if (dayIndex === 0) assert.equal(input.resources[0].slots[0].windows.length, 2)
    const cas = construireCasSolveur(input)
    assert.equal(cas.operations.length, input.operations.length)
    assert.deepEqual(cas.operations.map(operation => operation.id).sort(), input.operations.map(operation => operation.id).sort())
    assert.equal(cas.engagementAllowed, false)
  }
})

test('REC-02 · clés initiales et règles de réglage propagées au worker et au contrôleur', () => {
  const raw = createRec02Input(0)
  raw.setupRules = [{
    id: '55555555-5555-4555-8555-555555555555',
    sectionId: raw.sections[0].id,
    fromSetupKey: 'FAM-A',
    toSetupKey: 'FAM-B',
    setupSeconds: 123,
  }]
  const input = SimulationInput.parse(raw)
  const photograph = contexteDomainDepuisPhotographie(input, new Date(input.referenceDate)).contexte
  assert.equal(photograph.slots[0].initialSetupKey, 'FAM-A')
  assert.equal(photograph.setupRules[0].setupSeconds, 123)
  assert.equal(construireCasSolveur(input).setupRules[0].setupSeconds, 123)
  const plan = buildPlanInput(buildOriginalContext(input), [], []).input
  assert.equal(plan.slots[0].initialSetupKey, 'FAM-A')
  assert.equal(plan.setupRules[0].setupSeconds, 123)
})

test('REC-02 · référence vérifiée et comparaison identique sans écart inventé', () => {
  for (const dayIndex of [0, 1]) {
    const input = SimulationInput.parse(createRec02Input(dayIndex))
    const context = contexteDomainDepuisPhotographie(input, new Date(input.referenceDate)).contexte
    const reference = construireReference(context)
    const verification = verifierPlan({ ...context, segments: reference.segments })
    assert.deepEqual(verification.violations, [])
    const differences = comparerOperations(reference.segments, reference.segments, context.operations, context.zones)
    assert.ok(differences.every(difference =>
      ['inchang', 'non-place'].includes(difference.statut) &&
      difference.segmentsAjoutes === 0 && difference.segmentsRetires === 0 && difference.deltaSeconds === null,
    ))
    const indicators = calculerIndicateurs({
      operations: context.operations,
      segments: reference.segments,
      fenetre: { debut: 0, fin: context.horizonSeconds },
      maintenantSeconds: 0,
      zones: context.zones,
    })
    const deltas = comparerIndicateursDetaille(indicators, indicators)
    assert.equal(deltas.retardCumuleSeconds, 0)
    assert.equal(deltas.operationsDeplacees, 0)
    assert.equal(deltas.setupSeconds, 0)
  }
})
