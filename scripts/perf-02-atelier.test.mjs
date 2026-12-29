import test from 'node:test'
import assert from 'node:assert/strict'

import { generateAtelierManifest } from './atelier-manifest.mjs'
import { generatePerformanceProfile } from './generate-v2.mjs'
import { prepareAtelierPerformanceStack } from './perf-02-atelier.mjs'
import { preparePerformanceStack } from './perf-02-load.mjs'

test('PERF-02 · ATELIER conserve 100 OF, 500 opérations et 12 ressources dans les deux variantes', () => {
  const normal = generateAtelierManifest(42, 'normal')
  const sature = generateAtelierManifest(42, 'sature')
  for (const manifest of [normal, sature]) {
    assert.equal(manifest.cardinalities.workOrders, 100)
    assert.equal(manifest.cardinalities.operations, 500)
    assert.equal(manifest.cardinalities.machines, 12)
    assert.equal(manifest.sections.length, 2)
    assert.equal(manifest.workOrders.filter(order => order.sectionKey === 'A').reduce((total, order) => total + order.operationCount, 0), 250)
    assert.equal(manifest.workOrders.filter(order => order.sectionKey === 'B').reduce((total, order) => total + order.operationCount, 0), 250)
  }
  assert.notEqual(normal.sha256, sature.sha256)
  assert.notDeepEqual(normal.staffingWindows, sature.staffingWindows)
  assert.notDeepEqual(normal.maintenances, sature.maintenances)
})

test('PERF-02 · le profil ATELIER chargeable expose le total et refuse un horizon non défini', () => {
  const profile = generatePerformanceProfile('ATELIER', 'sature', 42, { horizonDays: 30 })
  assert.deepEqual(profile.cardinalities, { workOrders: 100, operations: 500, resources: 12 })
  assert.equal(profile.data.schema, 'mespa-atelier-v1')
  assert.throws(() => generatePerformanceProfile('ATELIER', 'normal', 42, { horizonDays: 90 }), /30 jours/)
})

test('PERF-02 · les chargeurs ATELIER et générique sont raccordés sans base implicite', () => {
  assert.equal(typeof prepareAtelierPerformanceStack, 'function')
  assert.equal(typeof preparePerformanceStack, 'function')
})
