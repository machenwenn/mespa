import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'

import { totpAt } from '../packages/application/dist/index.js'
import { amorcerInstallation, authentifierLocal, creerSessionAuth, enrolerMfa } from '../packages/persistence/dist/index.js'
import pg from 'pg'

const databaseUrl = process.env.DATABASE_URL
const locallyIsolated = (() => {
  if (!databaseUrl) return false
  try {
    const url = new URL(databaseUrl)
    return ['127.0.0.1', 'localhost', '::1'].includes(url.hostname) && url.pathname.endsWith('_recovery')
  } catch {
    return false
  }
})()
const actif = Boolean(databaseUrl && locallyIsolated && process.env.MESPA_RECOVERY_TEST_ALLOW_RESET === '1')
const skip = actif ? false : 'Base loopback *_recovery et MESPA_RECOVERY_TEST_ALLOW_RESET=1 requis'
const oldPassword = 'ancien-mot-de-passe-FICTIF-026'
const newPassword = 'nouveau-mot-de-passe-FICTIF-026'

function migrate(command) {
  execFileSync(process.execPath, ['scripts/migrate.mjs', command], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  })
}

function recovery(env) {
  return spawnSync(process.execPath, ['scripts/recovery.mjs'], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  })
}

test('MES-026 · récupération locale approuvée et auditée', { skip }, async t => {
  migrate('up')
  const pool = new pg.Pool({ connectionString: databaseUrl })
  t.after(async () => {
    await pool.query('TRUNCATE site CASCADE')
    await pool.query('TRUNCATE mespa_user CASCADE')
    await pool.end()
    migrate('down')
  })
  await pool.query('TRUNCATE site CASCADE')
  await pool.query('TRUNCATE mespa_user CASCADE')
  const bootstrap = await amorcerInstallation(pool, {
    email: 'recovery@example.invalid',
    displayName: 'Admin récupération fictif',
    password: oldPassword,
    siteCode: 'SITE-RECOVERY',
    timezone: 'Europe/Paris',
    correlationId: crypto.randomUUID(),
  })
  await enrolerMfa(pool, {
    userId: bootstrap.userId,
    code: totpAt(bootstrap.mfaSecret, Date.now()),
    correlationId: crypto.randomUUID(),
  })
  const session = await creerSessionAuth(pool, {
    userId: bootstrap.userId,
    secret: 'secret-de-test-recovery-0123456789-abcdefghijklmnopqrstuvwxyz',
    purpose: 'session',
    ttlSeconds: 3600,
  })
  await pool.query(
    'UPDATE mespa_user SET disabled_at = now(), failed_attempts = 5, locked_until = now() + interval \'1 hour\' WHERE id = $1',
    [bootstrap.userId],
  )
  const before = await pool.query('SELECT password_hash, mfa_secret, lock_version FROM mespa_user WHERE id = $1', [bootstrap.userId])
  const database = new URL(databaseUrl).pathname.slice(1)
  const approved = {
    DATABASE_URL: databaseUrl,
    MESPA_RECOVERY_APPROVAL: 'RECUPERATION_LOCALE_AUTORISEE',
    MESPA_RECOVERY_DATABASE_CONFIRM: database,
    MESPA_RECOVERY_EMAIL: 'recovery@example.invalid',
    MESPA_RECOVERY_OPERATOR: 'Opératrice de secours fictive',
    MESPA_RECOVERY_MOTIVE: 'Récupération synthétique du compte administrateur',
    MESPA_RECOVERY_NEW_PASSWORD: newPassword,
  }

  await t.test('refuse sans approbation explicite et sans mutation', async () => {
    const env = { ...approved }
    delete env.MESPA_RECOVERY_APPROVAL
    const result = recovery(env)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /APPROVAL/)
    const current = await pool.query('SELECT disabled_at, lock_version FROM mespa_user WHERE id = $1', [bootstrap.userId])
    assert.ok(current.rows[0].disabled_at)
    assert.equal(current.rows[0].lock_version, before.rows[0].lock_version)
  })

  await t.test('refuse une base non loopback avant toute connexion', async () => {
    const result = recovery({ ...approved, DATABASE_URL: 'postgres://mespa:mespa@postgres.example.invalid/mespa' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /loopback/)
  })

  await t.test('réactive, change le secret, révoque et audite sans divulguer les secrets', async () => {
    const result = recovery(approved)
    assert.equal(result.status, 0, result.stderr)
    const payload = JSON.parse(result.stdout)
    assert.equal(payload.status, 'RECOVERY_COMPLETED')
    assert.equal(payload.passwordChanged, true)
    assert.equal(payload.mfaEnrollmentRequired, true)
    assert.ok(payload.sessionsRevoked >= 1)
    const current = await pool.query(
      'SELECT password_hash, mfa_secret, mfa_enabled, disabled_at, failed_attempts, locked_until, lock_version FROM mespa_user WHERE id = $1',
      [bootstrap.userId],
    )
    const user = current.rows[0]
    assert.equal(user.disabled_at, null)
    assert.equal(user.mfa_enabled, false)
    assert.equal(user.failed_attempts, 0)
    assert.equal(user.locked_until, null)
    assert.notEqual(user.password_hash, before.rows[0].password_hash)
    assert.notEqual(user.mfa_secret, before.rows[0].mfa_secret)
    assert.equal(user.lock_version, before.rows[0].lock_version + 1)
    const revoked = await pool.query('SELECT revoked_at FROM auth_session WHERE id = $1', [session.sessionId])
    assert.ok(revoked.rows[0].revoked_at)
    const audit = await pool.query("SELECT * FROM audit_event WHERE action = 'auth.recovery' AND result = 'ok' ORDER BY id DESC LIMIT 1")
    assert.equal(audit.rows[0].motive, approved.MESPA_RECOVERY_MOTIVE)
    assert.equal(audit.rows[0].payload.operator, approved.MESPA_RECOVERY_OPERATOR)
    assert.equal(audit.rows[0].payload.passwordChanged, true)
    const output = result.stdout + result.stderr
    assert.ok(!output.includes(oldPassword))
    assert.ok(!output.includes(newPassword))
    assert.ok(!output.includes(user.mfa_secret))
    assert.ok(!output.includes(user.password_hash))
    const login = await authentifierLocal(pool, {
      email: 'recovery@example.invalid',
      password: newPassword,
      correlationId: crypto.randomUUID(),
    })
    assert.equal(login.status, 'MFA_ENROLLMENT_REQUIRED')
    assert.equal(login.mfaSecret, user.mfa_secret)
  })

  await t.test('audite aussi une cible refusée sans la créer', async () => {
    const result = recovery({ ...approved, MESPA_RECOVERY_EMAIL: 'absent@example.invalid' })
    assert.equal(result.status, 1)
    assert.equal(JSON.parse(result.stdout).status, 'REFUSED')
    const audit = await pool.query("SELECT * FROM audit_event WHERE action = 'auth.recovery' AND result = 'refused' ORDER BY id DESC LIMIT 1")
    assert.equal(audit.rows[0].payload.operator, approved.MESPA_RECOVERY_OPERATOR)
    const count = await pool.query('SELECT count(*)::int AS n FROM mespa_user')
    assert.equal(count.rows[0].n, 1)
  })
})
