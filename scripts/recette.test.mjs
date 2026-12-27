// Oracles sur les exemples, indépendants du futur moteur de production.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { generate } from './generate.mjs'

test('OPT-01 · comparer les deux ordres possibles sur la machine unique', () => {
  const data = JSON.parse(readFileSync(new URL('../examples/solver.json', import.meta.url)))
  assert.equal(data.machineCount, 1)
  assert.equal(data.jobs.length, 2)
  function score(jobs) {
    let end = 0
    let cost = 0
    for (const job of jobs) {
      end += job.duration
      cost += job.weight * Math.max(0, end - job.due)
    }
    assert.ok(end <= data.horizon)
    return { order: jobs.map(job => job.id), cost }
  }
  const first = data.jobs.toSorted((a, b) => b.priority - a.priority)
  const baseline = score(first)
  const best = [baseline, score(first.toReversed())].sort((a, b) => a.cost - b.cost)[0]
  assert.deepEqual(baseline.order, data.expected.baselineOrder)
  assert.equal(baseline.cost, data.expected.baselineWeightedTardiness)
  assert.deepEqual(best.order, data.expected.optimalOrder)
  assert.equal(best.cost, data.expected.optimalWeightedTardiness)
  assert.ok(best.cost < baseline.cost)
})

test('CHG-01 · une seule correction du temps de production', () => {
  const seconds = (q, ref, raw, setup, startup, percent) =>
    setup + startup + Math.ceil(q * raw * 100 / (ref * percent))
  assert.deepEqual([80, 100, 110, 300].map(p => seconds(20, 10, 3600, 1800, 0, p)),
    [10800, 9000, 8346, 4200])
  assert.equal(seconds(5, 10, 3600, 600, 120, 100), 2520)
})

test('GNT-01 · une translation conserve les segments et la pause', () => {
  const segments = [[8, 10], [11, 12]]
  const target = segments.map(([a, b]) => [a + 1, b + 1])
  assert.deepEqual(target, [[9, 11], [12, 13]])
  assert.equal(target[1][0] - target[0][1], segments[1][0] - segments[0][1])
  assert.ok(target.some(([a, b]) => a < 13 && b > 12)) // fermeture de 12 h à 13 h
})

test('GEN-01 · reproductibilité et limites', () => {
  assert.deepEqual(generate(42, 17), generate(42, 17))
  assert.notDeepEqual(generate(1, 21).operations, generate(2, 21).operations)
  assert.throws(() => generate(-1, 1), RangeError)
  assert.throws(() => generate(1, 20001), RangeError)
})

test('GEN-01 · volume usine et références des ressources et prédécesseurs', () => {
  const data = generate(42, 20000)
  assert.equal(data.orders.length, 5000)
  assert.equal(data.operations.length, 20000)
  assert.equal(data.machines.length, 200)
  const machines = new Map(data.machines.map(m => [m.id, m.poolId]))
  const pools = new Set(data.pools.map(p => p.id))
  const orders = new Set(data.orders.map(o => o.id))
  const seen = new Map()
  for (const op of data.operations) {
    assert.ok(orders.has(op.orderId) && !seen.has(op.id))
    assert.ok(pools.has(op.poolId))
    assert.ok(op.machineIds.every(id => machines.get(id) === op.poolId))
    if (op.predecessorId) assert.equal(seen.get(op.predecessorId), op.orderId)
    seen.set(op.id, op.orderId)
  }
})
