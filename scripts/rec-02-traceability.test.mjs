import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  buildTraceability,
  evaluateRec02,
  REC02_REQUIREMENTS,
  renderTraceability,
} from './rec-02-traceability.mjs'

const OLD = '1111111111111111111111111111111111111111'
const START = '3333333333333333333333333333333333333333'
const CANDIDATE = '2222222222222222222222222222222222222222'

function root(t) {
  const directory = mkdtempSync(join(tmpdir(), 'mespa-rec02-trace-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function successfulExecutions() {
  return REC02_REQUIREMENTS.map(requirement => ({
    id: requirement.id,
    status: 'réussi',
    commit: CANDIDATE,
    artifact: `preuves/${requirement.id}.json`,
    command: `pnpm test:${requirement.id}`,
    observed: 'Résultat observable consigné',
    skipped: 0,
    ciRun: 'https://ci.example.invalid/run/1',
    changes: 'Chemin rejoué sur le candidat',
  }))
}

test('REC-02 · historique et candidat distincts, absence MES-019 visible', t => {
  const directory = root(t)
  const recipe = join(directory, 'docs/recette')
  mkdirSync(recipe, { recursive: true })
  writeFileSync(join(recipe, 'MES-018-preuve.md'), `Commit de départ : ${START}\nCommit testé : ${OLD}`)
  const rows = buildTraceability({
    root: directory,
    executions: [],
    candidateCommit: CANDIDATE,
  })
  assert.equal(rows.length, REC02_REQUIREMENTS.length)
  assert.ok(rows.every(row => row.candidate.status === 'non exécuté'))
  assert.equal(evaluateRec02(rows).status, 'suspendu')
  const gam = rows.find(row => row.id === 'GAM-02')
  const chg = rows.find(row => row.id === 'CHG-02')
  assert.equal(gam.historical.commit, OLD)
  assert.equal(chg.historical.status, 'absente')
  assert.ok(renderTraceability(rows, CANDIDATE).includes('**absente**'))
})

test('REC-02 · une preuve historique ne valide pas un autre commit', t => {
  const directory = root(t)
  assert.throws(() => buildTraceability({
    root: directory,
    candidateCommit: CANDIDATE,
    executions: [{ id: 'GAM-02', status: 'réussi', commit: OLD }],
  }), /autre commit/)
})

test('REC-02 · matrice complète propose seulement la revue humaine', t => {
  const rows = buildTraceability({ root: root(t), executions: successfulExecutions(), candidateCommit: CANDIDATE })
  assert.equal(evaluateRec02(rows).status, 'revue humaine à proposer')
  const markdown = renderTraceability(rows, CANDIDATE)
  assert.ok(markdown.includes('Décision de démarrer PIL-01 : **en attente**'))
  assert.ok(markdown.includes('Bascule de production | **hors périmètre**'))
})

test('REC-02 · CI absente ou test critique ignoré maintient la suspension', t => {
  const executions = successfulExecutions()
  executions[0].ciRun = null
  executions[1].skipped = 1
  const rows = buildTraceability({ root: root(t), executions, candidateCommit: CANDIDATE })
  const evaluation = evaluateRec02(rows)
  assert.equal(evaluation.status, 'suspendu')
  assert.deepEqual(evaluation.missing.map(row => row.id), ['GAM-02', 'CHG-02'])
})

test('REC-02 · refuse les exécutions dupliquées ou inconnues', t => {
  const directory = root(t)
  const duplicate = successfulExecutions()
  duplicate.push({ ...duplicate[0] })
  assert.throws(() => buildTraceability({
    root: directory,
    executions: duplicate,
    candidateCommit: CANDIDATE,
  }), /GAM-02.*doublon/i)
  assert.throws(() => buildTraceability({
    root: directory,
    executions: [{ id: 'INCONNU', status: 'réussi', commit: CANDIDATE }],
    candidateCommit: CANDIDATE,
  }), /INCONNU.*inconnu/i)
})

test('REC-02 · un succès exige des preuves non vides et un résultat observable', async t => {
  for (const field of ['artifact', 'command', 'observed', 'ciRun', 'changes']) {
    await t.test(field, t => {
      const executions = successfulExecutions()
      executions[0][field] = '   '
      const rows = buildTraceability({ root: root(t), executions, candidateCommit: CANDIDATE })
      const evaluation = evaluateRec02(rows)
      assert.equal(evaluation.status, 'suspendu')
      assert.deepEqual(evaluation.missing.map(row => row.id), ['GAM-02'])
    })
  }
  await t.test('observed absent', t => {
    const executions = successfulExecutions()
    delete executions[0].observed
    const rows = buildTraceability({ root: root(t), executions, candidateCommit: CANDIDATE })
    assert.equal(evaluateRec02(rows).status, 'suspendu')
  })
})

test('REC-02 · ne devine pas le commit testé depuis le commit de départ', t => {
  const directory = root(t)
  const recipe = join(directory, 'docs/recette')
  mkdirSync(recipe, { recursive: true })
  writeFileSync(join(recipe, 'MES-018-preuve.md'), `Commit de départ : ${START}`)
  const rows = buildTraceability({ root: directory, executions: [], candidateCommit: CANDIDATE })
  assert.equal(rows.find(row => row.id === 'GAM-02').historical.commit, null)
})

test('REC-02 · distingue un défaut bloquant d’un objectif de service non atteint', t => {
  const service = successfulExecutions()
  const perf = service.find(execution => execution.id === 'PERF-02')
  perf.status = 'échoué'
  perf.failureClass = 'objectif-service'
  perf.observed = 'PERF-02 au-dessus du seuil, matrice incomplète'
  const serviceRows = buildTraceability({ root: root(t), executions: service, candidateCommit: CANDIDATE })
  assert.equal(evaluateRec02(serviceRows).status, 'suspendu')

  const defect = successfulExecutions()
  const verification = defect.find(execution => execution.id === 'VER-02')
  verification.status = 'échoué'
  verification.failureClass = 'contrainte-dure'
  verification.observed = 'Violation de capacité acceptée par le contrôleur'
  const defectRows = buildTraceability({ root: root(t), executions: defect, candidateCommit: CANDIDATE })
  assert.equal(evaluateRec02(defectRows).status, 'défavorable')
})

test('REC-02 · chaque écart indique le test, le responsable et le critère de sortie', t => {
  const rows = buildTraceability({ root: root(t), executions: [], candidateCommit: CANDIDATE })
  const markdown = renderTraceability(rows, CANDIDATE)
  assert.ok(markdown.includes('Test ou preuve à compléter'))
  assert.ok(markdown.includes('Responsable'))
  assert.ok(markdown.includes('Critère de sortie'))
  const perf = rows.find(row => row.id === 'PERF-02')
  assert.ok(perf.responsible.length > 0)
  assert.ok(perf.exitCriterion.includes('PERF-02'))
})
