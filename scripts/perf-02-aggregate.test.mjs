import test from 'node:test'
import assert from 'node:assert/strict'

import { aggregatePerformanceReports, REQUIRED_CELLS } from './perf-02-aggregate.mjs'
import { PERFORMANCE_TARGETS } from './perf-02.mjs'

const COMMIT = 'a'.repeat(40)
const COUNTS = {
  ATELIER: [500, 500],
  CALCUL: [1000, 1000],
  VUE: [5000, 5000],
  VOLUME: [20_000, 20_000],
}

function report(cell, sessions = 1, concurrent = false, sectionKey = null, sessionIndex = 0) {
  const [profileExpectedOperations, profileExpectedSegments] = COUNTS[cell.profile]
  const expectedOperations = cell.profile === 'ATELIER' ? 250 : profileExpectedOperations
  const expectedSegments = cell.profile === 'ATELIER' ? 250 : profileExpectedSegments
  const targets = PERFORMANCE_TARGETS.filter(target =>
    target.id === 'calculate-1000' ? expectedOperations === 1000 :
      target.id === 'gantt-5000' ? expectedSegments === 5000 : true,
  )
  return {
    schema: 'mespa-performance-report-v1',
    commit: COMMIT,
    profile: cell.profile,
    variant: cell.variant,
    load: {
      horizonDays: cell.horizonDays,
      expectedOperations,
      expectedSegments,
      profileExpectedOperations,
      profileExpectedSegments,
      sectionKey,
      sectionCount: cell.profile === 'ATELIER' ? 2 : 1,
      sessions,
      sessionIndex,
      concurrent,
    },
    series: targets.map(target => ({
      id: target.id,
      summary: {
        count: target.minimumSamples,
        minimumSamples: target.minimumSamples,
        p95Ms: target.targetMs - 1,
        valid: true,
        targetMet: true,
        errorCount: 0,
        invalidCount: 0,
        timeoutCount: 0,
      },
    })),
    coverage: {},
  }
}

function executionReports(cell, sessions, concurrent) {
  return Array.from({ length: sessions }, (_, sessionIndex) => sessionIndex).flatMap(sessionIndex =>
    cell.profile === 'ATELIER'
      ? ['A', 'B'].map(sectionKey => report(cell, sessions, concurrent, sectionKey, sessionIndex))
      : [report(cell, sessions, concurrent, null, sessionIndex)],
  )
}

function completeReports() {
  return REQUIRED_CELLS.flatMap(cell => [1, 2].flatMap(sessions =>
    [false, true].flatMap(concurrent => executionReports(cell, sessions, concurrent)),
  ))
}

function cover(reports) {
  reports[0].coverage = Object.fromEntries([
    'browser', 'network', 'api', 'queue', 'model', 'solverSearch',
    'verification', 'engagement', 'sse', 'postgresql', 'heuristic',
  ].map(key => [key, true]))
}

test('PERF-02 · agrégation sans exécution ou échantillon restant suspendue', () => {
  assert.equal(aggregatePerformanceReports([]).status, 'suspendu')
  const partial = aggregatePerformanceReports([report(REQUIRED_CELLS[2])])
  assert.equal(partial.status, 'suspendu')
  assert.ok(partial.reasons.some(reason => reason.includes('exécution absente')))
  assert.ok(partial.reasons.some(reason => reason.includes('couverture non démontrée')))
})

test('PERF-02 · agrégat refuse une série mesurée sur une charge inéligible', () => {
  const candidate = report(REQUIRED_CELLS[2])
  candidate.series.push({ id: 'gantt-5000', summary: { count: 30, valid: true, targetMet: true } })
  const aggregate = aggregatePerformanceReports([candidate])
  assert.equal(aggregate.status, 'échoué')
  assert.ok(aggregate.reasons.some(reason => reason.includes('gantt-5000 inéligible')))
})

test('PERF-02 · agrégat complet évalue les dix cellules, les sections ATELIER et les deux modes de session', () => {
  const reports = completeReports()
  cover(reports)
  const aggregate = aggregatePerformanceReports(reports)
  assert.equal(aggregate.status, 'réussi')
  assert.equal(aggregate.executions.length, 72)
  assert.equal(aggregate.executions[0].sectionKey, 'A')
  assert.equal(aggregate.executions[0].sessionIndex, 0)
  assert.deepEqual(aggregate.reasons, [])
})

test('PERF-02 · agrégat conserve tout dépassement même si une autre exécution réussit', () => {
  const reports = completeReports()
  cover(reports)
  reports[1].series[0].summary.targetMet = false
  const aggregate = aggregatePerformanceReports(reports)
  assert.equal(aggregate.status, 'échoué')
  assert.ok(aggregate.reasons.some(reason => reason.includes('objectif p95 non démontré')))
})

test('PERF-02 · une section ATELIER absente maintient la suspension', () => {
  const reports = completeReports().filter(candidate => candidate.load.sectionKey !== 'B')
  cover(reports)
  const aggregate = aggregatePerformanceReports(reports)
  assert.equal(aggregate.status, 'suspendu')
  assert.ok(aggregate.reasons.some(reason => reason.includes('section B absente')))
})

test('PERF-02 · une session annoncée absente maintient la suspension', () => {
  const reports = completeReports().filter(candidate => candidate.load.sessions !== 2 || candidate.load.sessionIndex !== 1)
  cover(reports)
  const aggregate = aggregatePerformanceReports(reports)
  assert.equal(aggregate.status, 'suspendu')
  assert.ok(aggregate.reasons.some(reason => reason.includes('session 1 absente')))
})

test('PERF-02 · un timeout sur échantillon incomplet est un échec, pas une simple suspension', () => {
  const candidate = report(REQUIRED_CELLS[2])
  const calculation = candidate.series.find(series => series.id === 'calculate-1000')
  calculation.summary = { count: 0, valid: false, targetMet: null, errorCount: 1, invalidCount: 0, timeoutCount: 1, conflictCount: 0 }
  const aggregate = aggregatePerformanceReports([candidate])
  assert.equal(aggregate.status, 'échoué')
  assert.ok(aggregate.reasons.some(reason => reason.includes('calculate-1000 essais invalides')))
})
