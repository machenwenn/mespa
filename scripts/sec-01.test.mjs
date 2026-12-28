// SEC-01 (MES-005) : identité, autorisations, registre et audit sur PostgreSQL réel.
// S'exécute uniquement si DATABASE_URL est défini (CI) ; sinon les tests sont ignorés.

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

import pg from 'pg'

const URL_CONNEXION = process.env.DATABASE_URL
const actif = Boolean(URL_CONNEXION)

function migrer(commande) {
  execFileSync(process.execPath, ['scripts/migrate.mjs', commande], {
    env: { ...process.env, DATABASE_URL: URL_CONNEXION },
    stdio: 'pipe',
  })
}

test('SEC-01 · socle PostgreSQL pour la sécurité', { skip: !actif && 'DATABASE_URL absent' }, async t => {
  migrer('up')
  const client = new pg.Client({ connectionString: URL_CONNEXION })
  await client.connect()
  t.after(async () => {
    await client.end()
    migrer('down')
  })

  await t.test('les rôles du premier jalon et leurs permissions sont initialisés', async () => {
    const roles = await client.query('SELECT code FROM role ORDER BY code')
    assert.deepEqual(roles.rows.map(r => r.code), ['admin', 'lecteur', 'ordonnanceur', 'superviseur'])
    const compte = await client.query("SELECT count(*)::int AS n FROM permission WHERE code LIKE 'planning.%' OR code LIKE 'aps.%' OR code LIKE 'work-order.%' OR code LIKE 'admin.%'")
    assert.ok(compte.rows[0].n >= 13)
    const adminAps = await client.query("SELECT count(*)::int AS n FROM role_permission WHERE role_code = 'admin' AND permission_code = 'aps.apply'")
    assert.equal(adminAps.rows[0].n, 0, 'MES-026 retire à admin le droit implicite d’engager une simulation')
    const lecteurAps = await client.query("SELECT count(*)::int AS n FROM role_permission WHERE role_code = 'lecteur' AND permission_code = 'aps.apply'")
    assert.equal(lecteurAps.rows[0].n, 0, 'le lecteur ne doit pas appliquer de simulation (refus par défaut)')
  })

  await t.test('le journal d’audit est en ajout seul, même pour le propriétaire', async () => {
    await client.query(
      `INSERT INTO audit_event (actor_id, action, entity, scope, correlation_id, result, motive)
       VALUES (NULL, 'auth.login', 'session', 'site', '22222222-2222-4222-8222-222222222222', 'ok', 'Connexion réussie')`,
    )
    await assert.rejects(client.query('UPDATE audit_event SET motive = \'altéré\''), /ajout seul/)
    await assert.rejects(client.query('DELETE FROM audit_event'), /ajout seul/)
    const lu = await client.query('SELECT motive FROM audit_event ORDER BY id DESC LIMIT 1')
    assert.equal(lu.rows[0].motive, 'Connexion réussie')
  })

  await t.test('le rôle applicatif distinct ne peut ni modifier ni effacer le journal', async () => {
    const base = new URL(URL_CONNEXION)
    await client.query('DROP ROLE IF EXISTS mespa_app_test').catch(async () => {
      await client.query('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM mespa_app_test').catch(() => {})
      await client.query(`REVOKE ALL ON DATABASE ${base.pathname.slice(1)} FROM mespa_app_test`).catch(() => {})
      await client.query('DROP OWNED BY mespa_app_test').catch(() => {})
      await client.query('DROP ROLE IF EXISTS mespa_app_test').catch(() => {})
    })
    await client.query("CREATE ROLE mespa_app_test LOGIN PASSWORD 'mespa-app-test'")
    await client.query(`GRANT CONNECT ON DATABASE ${base.pathname.slice(1)} TO mespa_app_test`)
    await client.query('GRANT USAGE ON SCHEMA public TO mespa_app_test')
    await client.query('GRANT SELECT, INSERT ON audit_event TO mespa_app_test')
    await client.query('GRANT SELECT ON mespa_user, role, permission, role_permission, scope, user_role, module_registry TO mespa_app_test')
    t.after(async () => {
      // Nettoyage défensif : révoquer les privilèges avant de supprimer le rôle.
      await client.query('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM mespa_app_test').catch(() => {})
      await client.query(`REVOKE ALL ON DATABASE ${base.pathname.slice(1)} FROM mespa_app_test`).catch(() => {})
      await client.query('REVOKE USAGE ON SCHEMA public FROM mespa_app_test').catch(() => {})
      await client.query('DROP OWNED BY mespa_app_test').catch(() => {})
      await client.query('DROP ROLE IF EXISTS mespa_app_test').catch(() => {})
    })

    // Reconnexion directe avec le rôle applicatif.
    const appClient = new pg.Client({
      connectionString: `postgres://mespa_app_test:mespa-app-test@${base.host}${base.pathname}`,
    })
    await appClient.connect()
    t.after(() => appClient.end())

    await appClient.query(
      `INSERT INTO audit_event (actor_id, action, entity, scope, correlation_id, result, motive)
       VALUES (NULL, 'plan.moved', 'segment', 'section:sec-1', '22222222-2222-4222-8222-222222222222', 'ok', 'Déplacement')`,
    )
    await assert.rejects(appClient.query('UPDATE audit_event SET motive = \'x\''), /ajout seul|permission denied/)
    await assert.rejects(appClient.query('DELETE FROM audit_event'), /ajout seul|permission denied/)
    await assert.rejects(appClient.query('INSERT INTO role (code, label) VALUES (\'pirate\', \'Pirate\')'), /permission denied/)
  })
})
