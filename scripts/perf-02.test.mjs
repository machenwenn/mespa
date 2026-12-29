import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

import {
  PERFORMANCE_TARGETS,
  PerfHttpSession,
  coveredBySuccessful,
  measureSeries,
  nearestRank,
  runPerformanceCli,
  summarizeAttempts,
  validatePerformanceReport,
} from './perf-02.mjs'
import { generatePerformanceProfile } from './generate-v2.mjs'

test('PERF-02 · percentiles au rang supérieur et dispersion explicite', () => {
  assert.equal(nearestRank([1, 2, 3, 4], 0.5), 2)
  assert.equal(nearestRank([1, 2, 3, 4], 0.95), 4)
  assert.equal(nearestRank([10, 20, 30], 0.95), 30)
  assert.throws(() => nearestRank([], 0.95), RangeError)
  assert.throws(() => nearestRank([1], 1.01), RangeError)
  const summary = summarizeAttempts({
    name: 'lecture',
    targetMs: 500,
    minimumSamples: 4,
    warmups: [],
    attempts: [100, 200, 300, 400].map(durationMs => ({ durationMs, ok: true, timeout: false })),
  })
  assert.equal(summary.count, 4)
  assert.equal(summary.p50Ms, 200)
  assert.equal(summary.p95Ms, 400)
  assert.equal(summary.maxMs, 400)
  assert.ok(summary.standardDeviationMs > 0)
  assert.equal(summary.targetMet, true)
  assert.equal(summary.valid, true)
})

test('PERF-02 · échantillon incomplet, erreur ou résultat invalide interdit un verdict favorable', () => {
  const incomplete = summarizeAttempts({
    name: 'calcul',
    targetMs: 60_000,
    minimumSamples: 20,
    warmups: [],
    attempts: Array.from({ length: 19 }, (_, index) => ({ durationMs: index + 1, ok: true, timeout: false })),
  })
  assert.equal(incomplete.valid, false)
  assert.equal(incomplete.targetMet, null)
  const failed = summarizeAttempts({
    name: 'calcul',
    targetMs: 60_000,
    minimumSamples: 2,
    warmups: [{ durationMs: 1, ok: false, timeout: false, error: 'échauffement en échec' }],
    attempts: [
      { durationMs: 10, ok: true, timeout: false },
      { durationMs: 20, ok: false, timeout: true, error: 'délai dépassé' },
      { durationMs: 30, ok: true, timeout: false, invalid: 'solution non vérifiée' },
    ],
  })
  assert.equal(failed.valid, false)
  assert.equal(failed.targetMet, null)
  assert.equal(failed.errorCount, 2)
  assert.equal(failed.timeoutCount, 1)
  assert.equal(failed.totalAttempts, 4)
  assert.equal(failed.invalidCount, 1)
})

test('PERF-02 · trois échauffements puis mesures async bornées et brutes conservées', async () => {
  let calls = 0
  const result = await measureSeries({
    name: 'geste local',
    targetMs: 200,
    minimumSamples: 2,
    warmupCount: 3,
    attempt: async () => {
      calls += 1
      return { ok: true, timeout: false, detail: { call: calls } }
    },
  })
  assert.equal(calls, 5)
  assert.equal(result.warmups.length, 3)
  assert.equal(result.attempts.length, 2)
  assert.equal(result.summary.count, 2)
  assert.deepEqual(result.attempts.map(attempt => attempt.detail.call), [4, 5])
})

test('PERF-02 · timeout explicite et couverture jamais déduite d’une série vide', async () => {
  const timedOut = await measureSeries({
    name: 'calcul', targetMs: 60_000, minimumSamples: 1, warmupCount: 0,
    attempt: async () => { throw new DOMException('délai dépassé', 'TimeoutError') },
  })
  assert.equal(timedOut.attempts[0].timeout, true)
  assert.equal(timedOut.summary.timeoutCount, 1)
  assert.equal(coveredBySuccessful([], () => true), false)
  assert.equal(coveredBySuccessful([{ ok: true }], attempt => attempt.ok), true)
})

test('PERF-02 · les multiples Set-Cookie conservent la session MFA et appliquent les suppressions', async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, {
      'content-type': 'application/json',
      'set-cookie': [
        'mespa_session=; Max-Age=0; Path=/; HttpOnly',
        'mespa_mfa_pending=; Max-Age=0; Path=/; HttpOnly',
        'mespa_mfa_pending=pending-new; Path=/; HttpOnly',
        'mespa_csrf=csrf-new; Path=/; HttpOnly',
      ],
    })
    response.end('{}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    const session = new PerfHttpSession(`http://127.0.0.1:${address.port}`, 'mespa_session=old; mespa_mfa_pending=old')
    const response = await session.request('/cookies')
    assert.equal(response.status, 200)
    assert.equal(session.cookies.has('mespa_session'), false)
    assert.equal(session.cookies.get('mespa_mfa_pending'), 'pending-new')
    assert.equal(session.cookies.get('mespa_csrf'), 'csrf-new')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('PERF-02 · matrice complète et rapport strict', () => {
  assert.deepEqual(PERFORMANCE_TARGETS.map(target => [target.id, target.targetMs, target.minimumSamples]), [
    ['plan-read', 500, 30],
    ['gantt-5000', 2000, 30],
    ['local-gesture', 200, 30],
    ['validated-move', 1000, 30],
    ['calculate-1000', 60_000, 20],
  ])
  const validSummary = summarizeAttempts({
    name: 'x', targetMs: 500, minimumSamples: 1, warmups: [],
    attempts: [{ durationMs: 10, ok: true, timeout: false }],
  })
  const report = {
    schema: 'mespa-performance-report-v1',
    commit: 'a'.repeat(40),
    environment: { node: process.version },
    profile: 'CALCUL',
    variant: 'normal',
    seed: 42,
    series: PERFORMANCE_TARGETS.map(target => ({ id: target.id, summary: { ...validSummary, name: target.id, targetMs: target.targetMs, minimumSamples: target.minimumSamples } })),
  }
  assert.equal(validatePerformanceReport(report).valid, false)
  assert.ok(validatePerformanceReport(report).reasons.some(reason => reason.includes('échantillon')))
})

test('PERF-02 · profils de charge exacts, reproductibles et saturés distincts', () => {
  const expected = {
    ATELIER: { workOrders: 100, operations: 500, resources: 12 },
    CALCUL: { workOrders: 250, operations: 1000, resources: 12 },
    VUE: { workOrders: 1250, operations: 5000, resources: 200, segments: 5000 },
    VOLUME: { workOrders: 5000, operations: 20000, resources: 200 },
  }
  for (const [profile, cardinalities] of Object.entries(expected)) {
    const normal = generatePerformanceProfile(profile, 'normal', 42)
    const repeated = generatePerformanceProfile(profile, 'normal', 42)
    const saturated = generatePerformanceProfile(profile, 'sature', 42)
    assert.equal(normal.profile, profile)
    assert.equal(normal.variant, 'normal')
    assert.deepEqual(normal.cardinalities, cardinalities)
    assert.deepEqual(normal, repeated)
    assert.equal(normal.sha256, repeated.sha256)
    assert.notEqual(normal.sha256, saturated.sha256)
    assert.equal(normal.data.operations?.length ?? normal.data.cardinalities.operations, cardinalities.operations)
  }
  const volume90 = generatePerformanceProfile('VOLUME', 'normal', 42, { horizonDays: 90 })
  assert.equal(volume90.data.horizonSeconds, 90 * 86400)
  assert.throws(() => generatePerformanceProfile('VOLUME', 'normal', 42, { horizonDays: 31 }), RangeError)
  assert.throws(() => generatePerformanceProfile('AUTRE', 'normal', 42), RangeError)
})

test('PERF-02 · profils chargeables cohérents avec les services et les segments', () => {
  for (const profile of ['CALCUL', 'VUE', 'VOLUME']) {
    const generated = generatePerformanceProfile(profile, 'normal', 42)
    const data = generated.data
    assert.equal(data.schema, 'mespa-performance-load-v1')
    const cells = new Set(data.resourceGroups.map(group => group.cell))
    assert.equal(data.routings.length, cells.size * 4)
    assert.equal(data.resourceGroups.length, cells.size * 2)
    const routings = new Map(data.routings.map(routing => [routing.id, routing]))
    const groups = new Map(data.resourceGroups.map(group => [group.id, group]))
    const orders = new Map(data.workOrders.map(order => [order.id, order]))
    const operations = new Map(data.operations.map(operation => [operation.id, operation]))
    for (const operation of data.operations) {
      const order = orders.get(operation.orderId)
      const routing = routings.get(operation.routingId)
      assert.equal(order.routingId, routing.id)
      const step = routing.steps.find(candidate => candidate.code === operation.routingStepCode)
      assert.ok(step)
      assert.equal(step.interruptible, false)
      assert.deepEqual(operation.slotIds, groups.get(step.resourceGroupId).machineIds.map(machineId => `slot-${machineId}`))
      assert.equal(operation.poolId, step.workforcePoolId)
      if (operation.predecessorId) {
        const predecessor = operations.get(operation.predecessorId)
        assert.equal(predecessor.orderId, operation.orderId)
        assert.ok(routing.steps.find(candidate => candidate.code === predecessor.routingStepCode).position < step.position)
      }
    }
    for (const pool of data.workforcePools) {
      assert.ok(pool.windows.length > 0)
      assert.ok(pool.windows.every(window => window.end > window.start && window.headcount > 0))
    }
  }
  const volume90 = generatePerformanceProfile('VOLUME', 'normal', 42, { horizonDays: 90 }).data
  assert.ok(volume90.workforcePools.every(pool => {
    const end = Math.max(...pool.windows.map(window => window.end))
    return end > 88 * 86400 && end <= 90 * 86400
  }))
})

test('PERF-02 · manifeste de charge versionné reproductible', () => {
  const versioned = JSON.parse(readFileSync(new URL('../examples/jeux/performance-42.manifest.json', import.meta.url), 'utf8'))
  assert.equal(versioned.schema, 'mespa-performance-manifest-v1')
  assert.equal(versioned.profiles.length, 10)
  for (const expected of versioned.profiles) {
    const generated = generatePerformanceProfile(expected.profile, expected.variant, expected.seed, { horizonDays: expected.horizonDays })
    assert.equal(generated.sha256, expected.sha256)
    assert.deepEqual(generated.cardinalities, expected.cardinalities)
  }
})

test('PERF-02 · le mode concurrent exige deux sessions et un indice valide', async () => {
  await assert.rejects(runPerformanceCli(['--sessions', '1', '--concurrent'], {}), /exige deux sessions/)
  await assert.rejects(runPerformanceCli(['--sessions', '2', '--session-index', '2'], {}), /indice valide/)
})
