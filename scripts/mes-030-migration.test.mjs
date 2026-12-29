import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import pg from 'pg'

const root = fileURLToPath(new URL('../', import.meta.url))
const databaseUrl = process.env.DATABASE_URL
const isolated = (() => {
  if (!databaseUrl) return false
  try {
    const url = new URL(databaseUrl)
    return ['127.0.0.1', 'localhost', '::1'].includes(url.hostname) && url.pathname.endsWith('_migration')
  } catch {
    return false
  }
})()
const active = Boolean(databaseUrl && isolated && process.env.MESPA_MIGRATION_TEST_ALLOW_RESET === '1')
const skip = active ? false : 'Base loopback *_migration et MESPA_MIGRATION_TEST_ALLOW_RESET=1 requis'

function migrate(command, target) {
  const args = ['scripts/migrate.mjs', command]
  if (target) args.push(target)
  return spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
  })
}

test('MES-030 · migration 0016 additive et réversible', { skip }, async t => {
  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()
  t.after(() => client.end())
  await client.query('DROP SCHEMA public CASCADE')
  await client.query('CREATE SCHEMA public')
  let migration = migrate('up', '0015_job_worker_history')
  assert.equal(migration.status, 0, migration.stderr)
  const site = (await client.query("INSERT INTO site (code, timezone) VALUES ('SITE-MES-030', 'Europe/Paris') RETURNING id")).rows[0].id
  const section = (await client.query("INSERT INTO section (site_id, code, name) VALUES ($1, 'SECTION-MES-030', 'Mesures performance') RETURNING id", [site])).rows[0].id
  const input = (await client.query("INSERT INTO simulation_input (fingerprint, payload) VALUES ('mes-030-migration', '{}'::jsonb) RETURNING id")).rows[0].id
  const simulation = (await client.query('INSERT INTO simulation (section_id, input_id) VALUES ($1, $2) RETURNING id', [section, input])).rows[0].id
  const job = (await client.query("INSERT INTO job (simulation_id, state) VALUES ($1, 'SUCCEEDED') RETURNING id", [simulation])).rows[0].id
  const result = (await client.query("INSERT INTO simulation_result (job_id, simulation_id, solver_status, payload) VALUES ($1, $2, 'OPTIMAL', '{\"source\":\"avant-0016\"}'::jsonb) RETURNING id", [job, simulation])).rows[0].id

  await t.test('up ajoute les métriques sans altérer le résultat ancien', async () => {
    migration = migrate('up', '0016_mesures_performance')
    assert.equal(migration.status, 0, migration.stderr)
    const current = await client.query('SELECT payload, metrics FROM simulation_result WHERE id = $1', [result])
    assert.deepEqual(current.rows[0].payload, { source: 'avant-0016' })
    assert.deepEqual(current.rows[0].metrics, {})
    const constraint = await client.query("SELECT count(*)::int AS count FROM pg_constraint WHERE conname = 'simulation_result_metrics_object'")
    assert.equal(constraint.rows[0].count, 1)
    await client.query('UPDATE simulation_result SET metrics = $2 WHERE id = $1', [result, JSON.stringify({ modelMs: 12.5 })])
  })

  await t.test('down retire seulement les métriques et conserve la ligne métier', async () => {
    migration = migrate('down')
    assert.equal(migration.status, 0, migration.stderr)
    const columns = await client.query("SELECT count(*)::int AS count FROM information_schema.columns WHERE table_name = 'simulation_result' AND column_name = 'metrics'")
    assert.equal(columns.rows[0].count, 0)
    const current = await client.query('SELECT solver_status, payload FROM simulation_result WHERE id = $1', [result])
    assert.deepEqual(current.rows[0], { solver_status: 'OPTIMAL', payload: { source: 'avant-0016' } })
  })

  await t.test('up rejoué rétablit le défaut sans dupliquer le résultat', async () => {
    migration = migrate('up', '0016_mesures_performance')
    assert.equal(migration.status, 0, migration.stderr)
    const current = await client.query(`SELECT payload, metrics,
      (SELECT count(*)::int FROM simulation_result WHERE id = $1) AS results
      FROM simulation_result WHERE id = $1`, [result])
    assert.deepEqual(current.rows[0], {
      payload: { source: 'avant-0016' },
      metrics: {},
      results: 1,
    })
  })
})
