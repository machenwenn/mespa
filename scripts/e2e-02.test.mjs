import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { generateAtelierManifest } from './atelier-manifest.mjs'

const versioned = JSON.parse(readFileSync(new URL('../examples/jeux/atelier-42.manifest.json', import.meta.url), 'utf8'))

test('ATELIER · manifeste versionné reproductible et cardinalités exactes', () => {
  const generated = generateAtelierManifest(42)
  assert.deepEqual(generated, versioned)
  assert.deepEqual(generated.cardinalities, {
    sections: 2,
    machines: 12,
    workforcePools: 3,
    workOrders: 100,
    operations: 500,
    urgentOrders: 10,
    maintenances: 5,
    locks: 15,
  })
  assert.equal(generated.staffingWindows.length, 270)
  assert.equal(generateAtelierManifest(42).sha256, generated.sha256)
  assert.notEqual(generateAtelierManifest(43).sha256, generated.sha256)
})

test('E2E-02 · commande racine, deux moteurs et job CI dédié', () => {
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const config = readFileSync(new URL('../apps/web/playwright.e2e.config.ts', import.meta.url), 'utf8')
  const spec = readFileSync(new URL('../apps/web/browser/e2e-02.spec.ts', import.meta.url), 'utf8')
  const orchestrator = readFileSync(new URL('./e2e-02.mjs', import.meta.url), 'utf8')
  assert.equal(packageJson.scripts['test:e2e'], 'node scripts/e2e-02.mjs')
  assert.equal(packageJson.scripts['test:e2e:atelier'], 'node scripts/e2e-02.mjs --profile ATELIER')
  assert.match(packageJson.scripts['test:migration'], /mes-029-migration\.test\.mjs/)
  assert.match(ci, /e2e-02:[\s\S]*pnpm test:e2e[\s\S]*pnpm test:e2e:atelier/)
  assert.match(ci, /playwright install --with-deps chromium firefox/)
  assert.match(ci, /actions\/upload-artifact@/)
  assert.match(config, /retries: 0/)
  assert.match(config, /actionTimeout: 15_000/)
  assert.match(spec, /chromium\.launch/)
  assert.match(spec, /firefox\.launch/)
  assert.match(orchestrator, /profile === 'MICRO' \? '3' : '1'/)
  assert.match(orchestrator, /availableLoopbackPort/)
  assert.match(orchestrator, /DROP DATABASE IF EXISTS/)
})

test('ATELIER · répartition des gammes et capacités locales', () => {
  const manifest = generateAtelierManifest(42)
  for (const section of manifest.sections) {
    const orders = manifest.workOrders.filter(order => order.sectionKey === section.key)
    assert.equal(orders.length, 50)
    assert.equal(orders.reduce((total, order) => total + order.operationCount, 0), 250)
    assert.deepEqual(orders.reduce((counts, order) => {
      counts[order.operationCount] = (counts[order.operationCount] ?? 0) + 1
      return counts
    }, {}), { 4: 1, 5: 48, 6: 1 })
  }
  const gam02 = manifest.routings.find(routing => routing.key === 'A-GAM-4')
  assert.equal(gam02.steps.reduce((total, step) => total + step.rawTimeSeconds + step.setupSeconds + step.startupSeconds, 0), 39600)
  assert.deepEqual(manifest.workforcePools.find(pool => pool.key === 'P1').capacities, [8, 5, 2])
  assert.deepEqual(manifest.workforcePools.find(pool => pool.key === 'P2').capacities, [4, 3, 2])
  assert.deepEqual(manifest.workforcePools.find(pool => pool.key === 'P3').capacities, [2, 1, 1])
  assert.deepEqual(manifest.workforcePools.find(pool => pool.key === 'P3').sharedSectionKeys, ['B'])
  assert.equal(new Set(manifest.maintenances.map(maintenance => maintenance.machineKey)).size, 5)
})
