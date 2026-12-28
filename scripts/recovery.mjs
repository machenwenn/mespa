import { generateTotpSecret, hashPassword } from '../packages/application/dist/index.js'
import { enTransaction } from '../packages/persistence/dist/db.js'
import { appendAudit } from '../packages/persistence/dist/planning.js'
import pg from 'pg'

function required(name, min = 1, max = 1000) {
  const value = process.env[name]?.trim() ?? ''
  if (value.length < min || value.length > max) {
    throw new Error(`${name} est requis (${min} à ${max} caractères)`)
  }
  return value
}

async function main() {
  if (process.env.MESPA_RECOVERY_APPROVAL !== 'RECUPERATION_LOCALE_AUTORISEE') {
    throw new Error('MESPA_RECOVERY_APPROVAL=RECUPERATION_LOCALE_AUTORISEE est requis')
  }
  const databaseUrl = required('DATABASE_URL', 10, 2000)
  const url = new URL(databaseUrl)
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
    throw new Error('La récupération est limitée à PostgreSQL sur loopback')
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''))
  if (!database || process.env.MESPA_RECOVERY_DATABASE_CONFIRM !== database) {
    throw new Error('MESPA_RECOVERY_DATABASE_CONFIRM doit nommer exactement la base de l’URL')
  }
  const email = required('MESPA_RECOVERY_EMAIL', 3, 254).toLowerCase()
  const operator = required('MESPA_RECOVERY_OPERATOR', 3, 200)
  const motive = required('MESPA_RECOVERY_MOTIVE', 10, 1000)
  const newPassword = process.env.MESPA_RECOVERY_NEW_PASSWORD
  if (newPassword !== undefined && (newPassword.length < 12 || newPassword.length > 128)) {
    throw new Error('MESPA_RECOVERY_NEW_PASSWORD doit contenir 12 à 128 caractères')
  }
  const correlationId = crypto.randomUUID()
  const [passwordHash, mfaSecret] = await Promise.all([
    newPassword === undefined ? Promise.resolve(null) : hashPassword(newPassword),
    Promise.resolve(generateTotpSecret()),
  ])
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 })
  try {
    const result = await enTransaction(pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(260028)')
      const found = await client.query(
        `SELECT u.id FROM mespa_user u
         WHERE u.email = $1 AND EXISTS (
           SELECT 1 FROM user_role ur JOIN scope s ON s.id = ur.scope_id
           WHERE ur.user_id = u.id AND ur.role_code = 'admin' AND s.kind = 'global'
         ) FOR UPDATE OF u`,
        [email],
      )
      const user = found.rows[0]
      if (!user) {
        await appendAudit(client, {
          actorId: null,
          action: 'auth.recovery',
          entity: 'mespa_user',
          scope: 'global:local',
          correlationId,
          result: 'refused',
          motive,
          payload: { operator, reason: 'compte global administrateur introuvable' },
        })
        return { status: 'REFUSED', correlationId }
      }
      await client.query(
        `UPDATE mespa_user SET
           password_hash = COALESCE($2, password_hash),
           mfa_secret = $3,
           mfa_enabled = FALSE,
           failed_attempts = 0,
           locked_until = NULL,
           disabled_at = NULL,
           lock_version = lock_version + 1
         WHERE id = $1`,
        [user.id, passwordHash, mfaSecret],
      )
      const revoked = await client.query(
        'UPDATE auth_session SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
        [user.id],
      )
      await appendAudit(client, {
        actorId: null,
        action: 'auth.recovery',
        entity: 'mespa_user',
        entityId: user.id,
        scope: 'global:local',
        correlationId,
        result: 'ok',
        motive,
        payload: { operator, mfaReset: true, passwordChanged: passwordHash !== null, sessionsRevoked: revoked.rowCount },
      })
      return {
        status: 'RECOVERY_COMPLETED',
        userId: user.id,
        correlationId,
        mfaEnrollmentRequired: true,
        passwordChanged: passwordHash !== null,
        sessionsRevoked: revoked.rowCount,
      }
    })
    if (result.status === 'REFUSED') {
      console.log(JSON.stringify(result))
      process.exitCode = 1
      return
    }
    console.log(JSON.stringify(result))
  } finally {
    await pool.end()
  }
}

main().catch(error => {
  console.error(`Échec de la récupération : ${error instanceof Error ? error.message : 'erreur inconnue'}`)
  process.exitCode = 1
})
