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
  if (command === 'up') argumentsCli.push('0014_scenarios_lecture')
  return spawnSync(process.execPath, argumentsCli, {
    cwd: root,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
  })
}

async function applyTo0013(client) {
  await client.query('DROP SCHEMA public CASCADE')
  await client.query('CREATE SCHEMA public')
  await client.query(
    `CREATE TABLE mespa_migration (
       version TEXT PRIMARY KEY,
       appliquee_le TIMESTAMPTZ NOT NULL DEFAULT now()
     )`,
  )
  const files = readdirSync(migrations).filter(name => name.endsWith('.up.sql') && name < '0014').sort()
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

async function permissions(client, userId) {
  const result = await client.query(
    `SELECT rp.permission_code
     FROM user_role ur
     JOIN role_permission rp ON rp.role_code = ur.role_code
     WHERE ur.user_id = $1
     ORDER BY rp.permission_code`,
    [userId],
  )
  return result.rows.map(row => row.permission_code)
}

test('MES-028 · migration 0014 réversible et droits lecteur préservés', { skip }, async t => {
  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()
  t.after(() => client.end())
  await applyTo0013(client)
  const site = (await client.query("INSERT INTO site (code, timezone) VALUES ('SITE-MES-028', 'Europe/Paris') RETURNING id")).rows[0].id
  const user = (await client.query("INSERT INTO mespa_user (email, display_name, password_hash) VALUES ('lecteur-mes028@example.invalid', 'Lecteur MES-028', 'hash-jetable') RETURNING id")).rows[0].id
  const scope = (await client.query("INSERT INTO scope (kind, ref_id) VALUES ('site', $1) RETURNING id", [site])).rows[0].id
  await client.query("INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, 'lecteur', $2)", [user, scope])

  const before = await permissions(client, user)
  assert.ok(!before.includes('aps.read'))
  assert.ok(!before.includes('planning.history'))
  assert.ok(before.includes('planning.read'))

  await t.test('up ajoute seulement les deux lectures et conserve les données', async () => {
    const result = migrate('up')
    assert.equal(result.status, 0, result.stderr)
    const after = await permissions(client, user)
    assert.ok(after.includes('aps.read'))
    assert.ok(after.includes('planning.history'))
    assert.ok(after.includes('planning.read'))
    assert.equal(after.length, before.length + 2)
    assert.equal((await client.query('SELECT count(*)::int AS n FROM mespa_user WHERE id = $1', [user])).rows[0].n, 1)
    assert.equal((await client.query("SELECT count(*)::int AS n FROM mespa_migration WHERE version = '0014_scenarios_lecture'")).rows[0].n, 1)
  })

  await t.test('down retire les deux droits sans supprimer le compte ni les droits antérieurs', async () => {
    const result = migrate('down')
    assert.equal(result.status, 0, result.stderr)
    const after = await permissions(client, user)
    assert.deepEqual(after, before)
    assert.equal((await client.query('SELECT count(*)::int AS n FROM mespa_user WHERE id = $1', [user])).rows[0].n, 1)
    assert.equal((await client.query("SELECT count(*)::int AS n FROM mespa_migration WHERE version = '0014_scenarios_lecture'")).rows[0].n, 0)
  })

  await t.test('up rejoué restitue les droits sans doublon', async () => {
    const result = migrate('up')
    assert.equal(result.status, 0, result.stderr)
    const after = await permissions(client, user)
    assert.ok(after.includes('aps.read'))
    assert.ok(after.includes('planning.history'))
    assert.equal(after.length, before.length + 2)
    assert.equal((await client.query("SELECT count(*)::int AS n FROM role_permission WHERE role_code = 'lecteur' AND permission_code IN ('aps.read', 'planning.history')")).rows[0].n, 2)
  })
})
