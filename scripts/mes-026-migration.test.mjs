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
const actif = Boolean(databaseUrl && isolated && process.env.MESPA_MIGRATION_TEST_ALLOW_RESET === '1')
const skip = actif ? false : 'Base loopback *_migration et MESPA_MIGRATION_TEST_ALLOW_RESET=1 requis'

function migrate(command) {
  const argumentsCli = ['scripts/migrate.mjs', command]
  if (command === 'up') argumentsCli.push('0013_administration')
  return spawnSync(process.execPath, argumentsCli, {
    cwd: root,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
  })
}

async function applyTo0012(client) {
  await client.query('DROP SCHEMA public CASCADE')
  await client.query('CREATE SCHEMA public')
  await client.query(
    `CREATE TABLE mespa_migration (
       version TEXT PRIMARY KEY,
       appliquee_le TIMESTAMPTZ NOT NULL DEFAULT now()
     )`,
  )
  const files = readdirSync(migrations).filter(name => name.endsWith('.up.sql') && name < '0013').sort()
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

test('MES-026 · migration 0012 → 0013, contraintes et retours refusés', { skip }, async t => {
  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()
  t.after(() => client.end())
  await applyTo0012(client)
  const site = (await client.query("INSERT INTO site (code, timezone) VALUES ('SITE-LEGACY', 'Europe/Paris') RETURNING id")).rows[0].id
  const section = (await client.query("INSERT INTO section (site_id, code, name) VALUES ($1, 'SECTION-LEGACY', 'Existant') RETURNING id", [site])).rows[0].id
  const resource = (await client.query("INSERT INTO resource (section_id, code, kind) VALUES ($1, 'M-LEGACY', 'machine') RETURNING id", [section])).rows[0].id
  const slot = (await client.query("INSERT INTO resource_slot (resource_id, label) VALUES ($1, 'Slot legacy') RETURNING id", [resource])).rows[0].id
  const user = (await client.query("INSERT INTO mespa_user (email, display_name, password_hash) VALUES ('legacy@example.invalid', 'Compte existant', 'hash-legacy-synthetique') RETURNING id")).rows[0].id
  const scope = (await client.query("INSERT INTO scope (kind, ref_id) VALUES ('site', $1) RETURNING id", [site])).rows[0].id
  await client.query("INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, 'lecteur', $2)", [user, scope])
  const article = (await client.query("INSERT INTO article (site_id, code, unit) VALUES ($1, 'ART-LEGACY', 'piece') RETURNING id", [site])).rows[0].id
  const revision = (await client.query("INSERT INTO article_revision (article_id, code, version) VALUES ($1, 'REV-LEGACY', 1) RETURNING id", [article])).rows[0].id
  const routing = (await client.query("INSERT INTO routing (article_revision_id, code, version) VALUES ($1, 'GAM-LEGACY', 1) RETURNING id", [revision])).rows[0].id
  const step = (await client.query(
    `INSERT INTO routing_step (
       routing_id, code, position, quantity_reference, quantity_unit,
       raw_time_seconds, raw_time_unit, setup_seconds, startup_seconds,
       efficiency_ratio, efficiency_unit, interruptible, pause_rule
     ) VALUES ($1, 'OP-LEGACY', 1, 1, 'piece', 60, 'second', 0, 0, 1, 'ratio', FALSE, 'AUCUNE') RETURNING id`,
    [routing],
  )).rows[0].id
  await client.query('INSERT INTO routing_step_slot (step_id, slot_id) VALUES ($1, $2)', [step, slot])
  await client.query("UPDATE article_revision SET status = 'PUBLISHED' WHERE id = $1", [revision])
  await client.query("UPDATE routing SET status = 'PUBLISHED', published_at = now() WHERE id = $1", [routing])

  await t.test('applique 0013 sans perdre les données et publie les nouvelles contraintes', async () => {
    const result = migrate('up')
    assert.equal(result.status, 0, result.stderr)
    const preserved = await client.query(
      `SELECT g.status, ar.status AS revision_status, u.email,
         (SELECT count(*)::int FROM routing_step_slot rss WHERE rss.step_id = $2) AS slots
       FROM routing g
       JOIN article_revision ar ON ar.id = g.article_revision_id
       JOIN mespa_user u ON u.id = $3
       WHERE g.id = $1`,
      [routing, step, user],
    )
    assert.equal(preserved.rows[0].status, 'PUBLISHED')
    assert.equal(preserved.rows[0].revision_status, 'PUBLISHED')
    assert.equal(preserved.rows[0].email, 'legacy@example.invalid')
    assert.equal(preserved.rows[0].slots, 1)
    const defaults = await client.query(
      `SELECT column_name, column_default FROM information_schema.columns
       WHERE table_name = 'routing_step' AND column_name IN ('setup_seconds', 'startup_seconds') ORDER BY column_name`,
    )
    assert.deepEqual(defaults.rows.map(row => row.column_default), [null, null])
    const tables = await client.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name IN ('auth_session', 'routing_step_group', 'resource_group')")
    assert.equal(tables.rows[0].n, 3)
  })

  await t.test('accepte deux slots et refuse le chevauchement de calendrier par contrainte', async () => {
    const secondSlot = (await client.query("INSERT INTO resource_slot (resource_id, label) VALUES ($1, 'Slot supplémentaire') RETURNING id", [resource])).rows[0].id
    assert.ok(secondSlot)
    const calendar = (await client.query("INSERT INTO calendar (site_id, label) VALUES ($1, 'Calendrier legacy') RETURNING id", [site])).rows[0].id
    const cycle = (await client.query("INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, 'Cycle legacy') RETURNING id", [calendar])).rows[0].id
    await client.query("INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local) VALUES ($1, $2, '08:00', '18:00')", [cycle, [1, 2, 3, 4, 5, 6, 7]])
    await client.query(
      "INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at) VALUES ($1, $2, $3, '2027-01-11T00:00:00Z', '2027-01-12T00:00:00Z')",
      [calendar, resource, cycle],
    )
    await assert.rejects(
      client.query(
        "INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at) VALUES ($1, $2, $3, '2027-01-11T12:00:00Z', '2027-01-13T00:00:00Z')",
        [calendar, resource, cycle],
      ),
      /calendar_assignment_resource_sans_chevauchement/,
    )
    await client.query('DELETE FROM resource_slot WHERE id = $1', [secondSlot])
  })

  await t.test('refuse le retour si une affectation globale existe', async () => {
    const globalScope = (await client.query("INSERT INTO scope (kind, ref_id) VALUES ('global', '00000000-0000-0000-0000-000000000000') ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id")).rows[0].id
    await client.query("INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, 'admin', $2)", [user, globalScope])
    const result = migrate('down')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /affectations globales/)
    await client.query("DELETE FROM user_role WHERE user_id = $1 AND role_code = 'admin'", [user])
  })

  await t.test('refuse le retour si un brouillon utilise un groupe', async () => {
    const group = (await client.query("INSERT INTO resource_group (section_id, code) VALUES ($1, 'GROUPE-DRAFT') RETURNING id", [section])).rows[0].id
    await client.query('INSERT INTO resource_group_slot (group_id, slot_id) VALUES ($1, $2)', [group, slot])
    const draftRevision = (await client.query("INSERT INTO article_revision (article_id, code, version) VALUES ($1, 'REV-DRAFT', 2) RETURNING id", [article])).rows[0].id
    const draftRouting = (await client.query("INSERT INTO routing (article_revision_id, code, version) VALUES ($1, 'GAM-DRAFT', 2) RETURNING id", [draftRevision])).rows[0].id
    const draftStep = (await client.query(
      `INSERT INTO routing_step (
         routing_id, code, position, quantity_reference, quantity_unit,
         raw_time_seconds, raw_time_unit, setup_seconds, startup_seconds,
         efficiency_ratio, efficiency_unit, interruptible, pause_rule
       ) VALUES ($1, 'OP-DRAFT', 1, 1, 'piece', 60, 'second', 0, 0, 1, 'ratio', FALSE, 'AUCUNE') RETURNING id`,
      [draftRouting],
    )).rows[0].id
    await client.query('INSERT INTO routing_step_group (step_id, group_id) VALUES ($1, $2)', [draftStep, group])
    const result = migrate('down')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /brouillons utilisent des groupes/)
    await client.query('DELETE FROM routing WHERE id = $1', [draftRouting])
    await client.query('DELETE FROM article_revision WHERE id = $1', [draftRevision])
    await client.query('DELETE FROM resource_group WHERE id = $1', [group])
  })

  await t.test('refuse le retour sur multi-slots sans restaurer l’ancienne contrainte', async () => {
    await client.query("INSERT INTO resource_slot (resource_id, label) VALUES ($1, 'Slot qui bloque le down')", [resource])
    const result = migrate('down')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /plusieurs slots/)
    const constraints = await client.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'resource_slot_resource_id_key'")
    assert.equal(constraints.rows[0].n, 0)
    await client.query("DELETE FROM resource_slot WHERE resource_id = $1 AND label = 'Slot qui bloque le down'", [resource])
  })

  await t.test('revient puis réapplique sans perdre la révision publiée', async () => {
    const down = migrate('down')
    assert.equal(down.status, 0, down.stderr)
    const preservedDown = await client.query('SELECT status FROM routing WHERE id = $1', [routing])
    assert.equal(preservedDown.rows[0].status, 'PUBLISHED')
    const oldUnique = await client.query("SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'resource_slot_resource_id_key'")
    assert.equal(oldUnique.rows[0].n, 1)
    const defaults = await client.query(
      `SELECT column_default FROM information_schema.columns
       WHERE table_name = 'routing_step' AND column_name IN ('setup_seconds', 'startup_seconds') ORDER BY column_name`,
    )
    assert.deepEqual(defaults.rows.map(row => row.column_default), ['0', '0'])
    const up = migrate('up')
    assert.equal(up.status, 0, up.stderr)
    const preservedUp = await client.query(
      `SELECT g.status, count(rss.slot_id)::int AS slots FROM routing g
       JOIN routing_step rs ON rs.routing_id = g.id
       LEFT JOIN routing_step_slot rss ON rss.step_id = rs.id
       WHERE g.id = $1 GROUP BY g.status`,
      [routing],
    )
    assert.equal(preservedUp.rows[0].status, 'PUBLISHED')
    assert.equal(preservedUp.rows[0].slots, 1)
  })
})
