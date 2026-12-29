import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import pg from 'pg'

const root = fileURLToPath(new URL('../', import.meta.url))
const migrations = join(root, 'infra', 'migrations')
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

function migrate(command) {
  const argumentsCli = ['scripts/migrate.mjs', command]
  if (command === 'up') argumentsCli.push('0015_job_worker_history')
  return spawnSync(process.execPath, argumentsCli, {
    cwd: root,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
  })
}

async function applyTo0014(client) {
  await client.query('DROP SCHEMA public CASCADE')
  await client.query('CREATE SCHEMA public')
  await client.query(`CREATE TABLE mespa_migration (
    version TEXT PRIMARY KEY,
    appliquee_le TIMESTAMPTZ NOT NULL DEFAULT now()
  )`)
  const files = readdirSync(migrations).filter(name => name.endsWith('.up.sql') && name < '0015').sort()
  for (const file of files) {
    const version = file.replace(/\.up\.sql$/, '')
    await client.query('BEGIN')
    try {
      await client.query(readFileSync(join(migrations, file), 'utf8'))
      await client.query('INSERT INTO mespa_migration (version) VALUES ($1)', [version])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }
  }
}

async function columns(client) {
  const result = await client.query(`SELECT table_name, column_name
    FROM information_schema.columns
    WHERE (table_name = 'job' AND column_name = 'last_worker_id')
       OR (table_name = 'simulation_result' AND column_name = 'worker_id')
    ORDER BY table_name, column_name`)
  return result.rows
}

test('MES-029 · migration 0015 réversible et historique worker préservé', { skip }, async t => {
  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()
  t.after(() => client.end())
  await applyTo0014(client)
  const site = (await client.query("INSERT INTO site (code, timezone) VALUES ('SITE-MES-029', 'Europe/Paris') RETURNING id")).rows[0].id
  const section = (await client.query("INSERT INTO section (site_id, code, name) VALUES ($1, 'SECTION-MES-029', 'Historique worker') RETURNING id", [site])).rows[0].id
  const input = (await client.query("INSERT INTO simulation_input (fingerprint, payload) VALUES ('mes-029-migration', '{}'::jsonb) RETURNING id")).rows[0].id
  const simulation = (await client.query('INSERT INTO simulation (section_id, input_id) VALUES ($1, $2) RETURNING id', [section, input])).rows[0].id
  const job = (await client.query("INSERT INTO job (simulation_id, state) VALUES ($1, 'SUCCEEDED') RETURNING id", [simulation])).rows[0].id
  const result = (await client.query("INSERT INTO simulation_result (job_id, simulation_id, solver_status, payload) VALUES ($1, $2, 'OPTIMAL', '{\"source\":\"avant-0015\"}'::jsonb) RETURNING id", [job, simulation])).rows[0].id

  await t.test('up ajoute la traçabilité sans altérer le job ni le résultat', async () => {
    const migration = migrate('up')
    assert.equal(migration.status, 0, migration.stderr)
    assert.deepEqual(await columns(client), [
      { table_name: 'job', column_name: 'last_worker_id' },
      { table_name: 'simulation_result', column_name: 'worker_id' },
    ])
    await client.query('UPDATE job SET last_worker_id = $2 WHERE id = $1', [job, 'worker-avant-arret'])
    await client.query('UPDATE simulation_result SET worker_id = $2 WHERE id = $1', [result, 'worker-avant-arret'])
    const preserved = await client.query(`SELECT j.id AS job_id, sr.id AS result_id, sr.payload
      FROM job j JOIN simulation_result sr ON sr.job_id = j.id WHERE j.id = $1`, [job])
    assert.equal(preserved.rows[0].job_id, job)
    assert.equal(preserved.rows[0].result_id, result)
    assert.deepEqual(preserved.rows[0].payload, { source: 'avant-0015' })
  })

  await t.test('down retire seulement les colonnes et conserve les lignes', async () => {
    const migration = migrate('down')
    assert.equal(migration.status, 0, migration.stderr)
    assert.deepEqual(await columns(client), [])
    const preserved = await client.query(`SELECT j.state, sr.solver_status, sr.payload
      FROM job j JOIN simulation_result sr ON sr.job_id = j.id WHERE j.id = $1`, [job])
    assert.deepEqual(preserved.rows[0], {
      state: 'SUCCEEDED',
      solver_status: 'OPTIMAL',
      payload: { source: 'avant-0015' },
    })
  })

  await t.test('up rejoué restitue les colonnes sans dupliquer les lignes', async () => {
    const migration = migrate('up')
    assert.equal(migration.status, 0, migration.stderr)
    assert.equal((await columns(client)).length, 2)
    const preserved = await client.query(`SELECT j.last_worker_id, sr.worker_id, sr.payload,
      (SELECT count(*)::int FROM job WHERE id = $1) AS jobs,
      (SELECT count(*)::int FROM simulation_result WHERE id = $2) AS results
      FROM job j JOIN simulation_result sr ON sr.job_id = j.id WHERE j.id = $1`, [job, result])
    assert.deepEqual(preserved.rows[0], {
      last_worker_id: null,
      worker_id: null,
      payload: { source: 'avant-0015' },
      jobs: 1,
      results: 1,
    })
  })
})
