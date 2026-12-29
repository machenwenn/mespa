import test from 'node:test'
import assert from 'node:assert/strict'

import {
  compareSnapshots,
  evaluateRecovery,
  isDistinctWalCoverage,
  sanitizeDatabaseUrl,
  validateRecoveryTarget,
} from './ops-02.mjs'

const source = 'postgres://user:secret@127.0.0.1:55430/mespa_ops02_source'
const target = 'postgres://user:secret@127.0.0.1:55431/mespa_ops02_target'

test('OPS-02 · deux instances loopback distinctes et confirmation explicite obligatoires', () => {
  const valid = validateRecoveryTarget({
    sourceUrl: source,
    targetUrl: target,
    approval: 'EXERCICE_ISOLE_AUTORISE',
    sourceConfirm: 'mespa_ops02_source',
    targetConfirm: 'mespa_ops02_target',
    targetInstanceConfirm: '127.0.0.1:55431',
  })
  assert.equal(valid.sourceDatabase, 'mespa_ops02_source')
  assert.equal(valid.targetDatabase, 'mespa_ops02_target')
  assert.throws(() => validateRecoveryTarget({
    sourceUrl: source, targetUrl: target, approval: '', sourceConfirm: 'mespa_ops02_source',
    targetConfirm: 'mespa_ops02_target', targetInstanceConfirm: '127.0.0.1:55431',
  }), /approbation/i)
  assert.throws(() => validateRecoveryTarget({
    sourceUrl: source, targetUrl: source, approval: 'EXERCICE_ISOLE_AUTORISE', sourceConfirm: 'mespa_ops02_source',
    targetConfirm: 'mespa_ops02_source', targetInstanceConfirm: '127.0.0.1:55430',
  }), /distincte/i)
  assert.throws(() => validateRecoveryTarget({
    sourceUrl: source, targetUrl: 'postgres://user:secret@postgres.example.invalid:55431/mespa_ops02_target',
    approval: 'EXERCICE_ISOLE_AUTORISE', sourceConfirm: 'mespa_ops02_source',
    targetConfirm: 'mespa_ops02_target', targetInstanceConfirm: 'postgres.example.invalid:55431',
  }), /loopback/i)
  assert.throws(() => validateRecoveryTarget({
    sourceUrl: source, targetUrl: target, approval: 'EXERCICE_ISOLE_AUTORISE', sourceConfirm: 'mespa_ops02_source',
    targetConfirm: 'mespa_ops02_target', targetInstanceConfirm: '127.0.0.1:55430',
  }), /instance/i)
})

test('OPS-02 · restauration physique sur même base et instance distincte', () => {
  const physicalTarget = 'postgres://user:secret@127.0.0.1:55432/mespa_ops02_source'
  const valid = validateRecoveryTarget({
    sourceUrl: source,
    targetUrl: physicalTarget,
    approval: 'EXERCICE_ISOLE_AUTORISE',
    sourceConfirm: 'mespa_ops02_source',
    targetConfirm: 'mespa_ops02_source',
    sourceInstanceConfirm: '127.0.0.1:55430',
    targetInstanceConfirm: '127.0.0.1:55432',
    mode: 'physical',
  })
  assert.equal(valid.targetDatabase, valid.sourceDatabase)
  assert.throws(() => validateRecoveryTarget({
    sourceUrl: source,
    targetUrl: target,
    approval: 'EXERCICE_ISOLE_AUTORISE',
    sourceConfirm: 'mespa_ops02_source',
    targetConfirm: 'mespa_ops02_target',
    targetInstanceConfirm: '127.0.0.1:55431',
    mode: 'physical',
  }), /même base/i)
})

test('OPS-02 · aucune credential dans les rapports', () => {
  assert.equal(sanitizeDatabaseUrl(source), 'postgres://127.0.0.1:55430/mespa_ops02_source')
  assert.ok(!sanitizeDatabaseUrl(source).includes('secret'))
  assert.ok(!sanitizeDatabaseUrl(source).includes('user'))
})

test('OPS-02 · comparaison des versions, relations, reçus, événements et audit', () => {
  const before = {
    tables: {
      plan_version: { count: 3, sha256: 'aaa' },
      plan_segment: { count: 8, sha256: 'bbb' },
      simulation_result: { count: 2, sha256: 'ccc' },
      command_receipt: { count: 4, sha256: 'ddd' },
      outbox_message: { count: 5, sha256: 'eee' },
      audit_event: { count: 6, sha256: 'fff' },
    },
  }
  assert.deepEqual(compareSnapshots(before, structuredClone(before)), { equal: true, differences: [] })
  const after = structuredClone(before)
  after.tables.plan_version.count = 4
  after.tables.outbox_message.sha256 = 'autre'
  const comparison = compareSnapshots(before, after)
  assert.equal(comparison.equal, false)
  assert.deepEqual(comparison.differences.map(difference => difference.table).sort(), ['outbox_message', 'plan_version'])
})

test('OPS-02 · le segment de couverture WAL doit être distinct du marqueur', () => {
  assert.equal(isDistinctWalCoverage('000000010000000000000053', '000000010000000000000054'), true)
  assert.equal(isDistinctWalCoverage('000000010000000000000053', '000000010000000000000053'), false)
  assert.equal(isDistinctWalCoverage('000000010000000000000053', ''), false)
})

test('OPS-02 · RPO et RTO mesurés, WAL et absence de double effet requis', () => {
  const base = {
    mode: 'physical',
    incidentInjected: true,
    walCovered: true,
    markerRecovered: true,
    expiredLeaseRecovery: true,
    rpoSeconds: 240,
    rtoSeconds: 3600,
    snapshotsEqual: true,
    workerRestarted: true,
    noDuplicateEffect: true,
    applicationRollbackChecked: true,
    degradedModesChecked: true,
  }
  assert.equal(evaluateRecovery(base).status, 'réussi')
  assert.equal(evaluateRecovery({ ...base, mode: 'logical', walCovered: false, rpoSeconds: null }).status, 'suspendu')
  assert.equal(evaluateRecovery({ ...base, walCovered: false }).status, 'suspendu')
  assert.equal(evaluateRecovery({ ...base, rpoSeconds: 301 }).status, 'échoué')
  assert.equal(evaluateRecovery({ ...base, rtoSeconds: 14_401 }).status, 'échoué')
  assert.equal(evaluateRecovery({ ...base, noDuplicateEffect: false }).status, 'échoué')
  assert.equal(evaluateRecovery({ ...base, snapshotsEqual: false }).status, 'échoué')
  assert.equal(evaluateRecovery({ ...base, workerRestarted: false }).status, 'suspendu')
  assert.equal(evaluateRecovery({ ...base, expiredLeaseRecovery: false }).status, 'suspendu')
  assert.equal(evaluateRecovery({ ...base, incidentInjected: false }).status, 'suspendu')
  assert.equal(evaluateRecovery({ ...base, incidentInjected: undefined }).status, 'suspendu')
  assert.equal(evaluateRecovery({ ...base, markerRecovered: false }).status, 'suspendu')
  assert.equal(evaluateRecovery({ ...base, expiredLeaseRecovery: undefined }).status, 'suspendu')
})
