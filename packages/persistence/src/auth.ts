import {
  generateTotpSecret,
  hashPassword,
  signSession,
  verifyPassword,
  verifyTotp,
} from '@mespa/application'
import { createHash, randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'

import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'
import { appendAudit, traduireErreurPg } from './planning.js'

export type SessionPurpose = 'session' | 'mfa-pending'

export interface UtilisateurAuth {
  id: string
  email: string
  displayName: string
  mfaEnabled: boolean
  lockVersion: number
}

interface UserRow {
  id: string
  email: string
  display_name: string
  password_hash: string
  mfa_secret: string | null
  mfa_enabled: boolean
  failed_attempts: number
  locked_until: Date | null
  disabled_at: Date | null
  lock_version: number
}

const USER_COLUMNS = `id, email, display_name, password_hash, mfa_secret, mfa_enabled,
  failed_attempts, locked_until, disabled_at, lock_version`

function mapUser(row: UserRow): UtilisateurAuth {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    mfaEnabled: row.mfa_enabled,
    lockVersion: row.lock_version,
  }
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

let dummyHash: Promise<string> | undefined

function hashFactice(): Promise<string> {
  dummyHash ??= hashPassword('mot-de-passe-factice-pour-temporisation')
  return dummyHash
}

export async function creerSessionAuth(
  pool: Pool,
  input: {
    userId: string
    secret: string
    purpose: SessionPurpose
    ttlSeconds: number
    at?: Date
  },
): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  const at = input.at ?? new Date()
  if (!Number.isInteger(input.ttlSeconds) || input.ttlSeconds <= 0 || input.ttlSeconds > 86_400) {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'durée de session invalide')
  }
  const sessionId = randomUUID()
  const expiresAt = new Date(at.getTime() + input.ttlSeconds * 1000)
  const token = signSession({
    sub: input.userId,
    sid: sessionId,
    purpose: input.purpose,
  }, input.secret, input.ttlSeconds, at.getTime())
  await pool.query(
    `INSERT INTO auth_session (id, user_id, token_hash, purpose, expires_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [sessionId, input.userId, tokenHash(token), input.purpose, expiresAt, at],
  )
  return { token, sessionId, expiresAt }
}

export async function validerSessionAuth(
  pool: Pool,
  input: {
    token: string
    userId: string
    sessionId: string
    purpose: SessionPurpose
    at?: Date
  },
): Promise<boolean> {
  const result = await pool.query(
    `SELECT s.id
     FROM auth_session s JOIN mespa_user u ON u.id = s.user_id
     WHERE s.id = $1 AND s.user_id = $2 AND s.token_hash = $3 AND s.purpose = $4
       AND s.revoked_at IS NULL AND s.expires_at > $5 AND u.disabled_at IS NULL`,
    [input.sessionId, input.userId, tokenHash(input.token), input.purpose, input.at ?? new Date()],
  )
  return result.rowCount === 1
}

export async function revoquerSessionAuth(
  pool: Pool,
  input: {
    sessionId: string
    userId: string
    correlationId: string
    at?: Date
    action?: 'auth.logout' | 'auth.mfa'
  },
): Promise<void> {
  const at = input.at ?? new Date()
  await enTransaction(pool, async client => {
    await client.query(
      'UPDATE auth_session SET revoked_at = $3 WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL',
      [input.sessionId, input.userId, at],
    )
    await appendAudit(client, {
      actorId: input.userId,
      action: input.action ?? 'auth.logout',
      entity: 'auth_session',
      entityId: input.sessionId,
      scope: `user:${input.userId}`,
      correlationId: input.correlationId,
      result: 'ok',
      motive: input.action === 'auth.mfa' ? 'Enrôlement MFA terminé' : 'Déconnexion locale',
      payload: {},
    })
  })
}

export async function amorcerInstallation(
  pool: Pool,
  input: {
    email: string
    displayName: string
    password: string
    siteCode: string
    timezone: string
    correlationId: string
    at?: Date
  },
): Promise<{ userId: string; siteId: string; mfaSecret: string }> {
  const at = input.at ?? new Date()
  const [passwordHash, mfaSecret] = await Promise.all([
    hashPassword(input.password),
    Promise.resolve(generateTotpSecret()),
  ])
  try {
    return await enTransaction(pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(260026)')
      const existing = await client.query('SELECT count(*)::int AS count FROM mespa_user')
      if (existing.rows[0]!.count !== 0) {
        throw new ErreurCommandePlanning('CONFLICT', 'l’installation locale est déjà amorcée')
      }
      const site = await client.query<{ id: string }>(
        'INSERT INTO site (code, timezone, created_at) VALUES ($1, $2, $3) RETURNING id',
        [input.siteCode, input.timezone, at],
      )
      const siteId = site.rows[0]!.id
      const user = await client.query<{ id: string }>(
        `INSERT INTO mespa_user (
           email, display_name, password_hash, mfa_secret, mfa_enabled, created_at
         ) VALUES ($1, $2, $3, $4, FALSE, $5) RETURNING id`,
        [input.email, input.displayName, passwordHash, mfaSecret, at],
      )
      const userId = user.rows[0]!.id
      const scope = await client.query<{ id: string }>(
        `INSERT INTO scope (kind, ref_id) VALUES ('global', '00000000-0000-0000-0000-000000000000')
         ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
      )
      await client.query(
        `INSERT INTO user_role (user_id, role_code, scope_id, granted_at)
         VALUES ($1, 'admin', $2, $3)`,
        [userId, scope.rows[0]!.id, at],
      )
      await appendAudit(client, {
        actorId: userId,
        action: 'auth.bootstrap',
        entity: 'mespa_user',
        entityId: userId,
        scope: 'global:local',
        correlationId: input.correlationId,
        result: 'ok',
        motive: 'Amorçage local unique du premier administrateur',
        payload: { siteId },
      })
      return { userId, siteId, mfaSecret }
    })
  } catch (error) {
    throw traduireErreurPg(error)
  }
}

type LoginResult =
  | { status: 'AUTHENTICATED'; user: UtilisateurAuth }
  | { status: 'MFA_ENROLLMENT_REQUIRED'; userId: string; mfaSecret: string }
  | { status: 'REFUSED'; code: 'UNAUTHENTICATED' | 'FORBIDDEN'; message: string }

export async function authentifierLocal(
  pool: Pool,
  input: {
    email: string
    password: string
    totpCode?: string
    correlationId: string
    at?: Date
  },
): Promise<Exclude<LoginResult, { status: 'REFUSED' }>> {
  const at = input.at ?? new Date()
  const result = await enTransaction<LoginResult>(pool, async client => {
    const found = await client.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM mespa_user WHERE email = $1 FOR UPDATE`,
      [input.email],
    )
    const row = found.rows[0]
    if (!row) {
      await verifyPassword(await hashFactice(), input.password)
      await appendAudit(client, {
        actorId: null,
        action: 'auth.login.refused',
        entity: 'mespa_user',
        scope: 'global:local',
        correlationId: input.correlationId,
        result: 'refused',
        motive: 'Identifiants locaux invalides',
        payload: {},
      })
      return { status: 'REFUSED', code: 'UNAUTHENTICATED', message: 'identifiants invalides' } as LoginResult
    }
    const refused = async (auditMotive: string): Promise<LoginResult> => {
      await appendAudit(client, {
        actorId: row.id,
        action: 'auth.login.refused',
        entity: 'mespa_user',
        entityId: row.id,
        scope: `user:${row.id}`,
        correlationId: input.correlationId,
        result: 'refused',
        motive: auditMotive,
        payload: {},
      })
      return { status: 'REFUSED', code: 'UNAUTHENTICATED', message: 'identifiants invalides' }
    }
    if (row.disabled_at) return refused('compte désactivé')
    if (row.locked_until && row.locked_until > at) return refused('compte temporairement verrouillé')
    const passwordOk = await verifyPassword(row.password_hash, input.password)
    const mfaOk = row.mfa_enabled && input.totpCode
      ? verifyTotp(row.mfa_secret ?? '', input.totpCode, at.getTime())
      : false
    if (!passwordOk || (row.mfa_enabled && !mfaOk)) {
      const attempts = row.failed_attempts + 1
      await client.query(
        `UPDATE mespa_user SET failed_attempts = $2,
           locked_until = CASE WHEN $2 >= 5 THEN $3 ELSE locked_until END,
           lock_version = lock_version + 1
         WHERE id = $1`,
        [row.id, attempts, new Date(at.getTime() + 15 * 60_000)],
      )
      return refused('authentification refusée')
    }
    if (!row.mfa_enabled) {
      const mfaSecret = row.mfa_secret ?? generateTotpSecret()
      if (!row.mfa_secret) {
        await client.query(
          'UPDATE mespa_user SET mfa_secret = $2, lock_version = lock_version + 1 WHERE id = $1',
          [row.id, mfaSecret],
        )
      }
      return { status: 'MFA_ENROLLMENT_REQUIRED', userId: row.id, mfaSecret }
    }
    await client.query(
      'UPDATE mespa_user SET failed_attempts = 0, locked_until = NULL WHERE id = $1',
      [row.id],
    )
    await appendAudit(client, {
      actorId: row.id,
      action: 'auth.login',
      entity: 'mespa_user',
      entityId: row.id,
      scope: `user:${row.id}`,
      correlationId: input.correlationId,
      result: 'ok',
      motive: 'Connexion locale avec MFA',
      payload: {},
    })
    return { status: 'AUTHENTICATED', user: mapUser(row) }
  })
  if (result.status === 'REFUSED') throw new ErreurCommandePlanning(result.code, result.message)
  return result
}

export async function enrolerMfa(
  pool: Pool,
  input: { userId: string; code: string; correlationId: string; at?: Date },
): Promise<UtilisateurAuth> {
  const at = input.at ?? new Date()
  const result = await enTransaction(pool, async client => {
    const found = await client.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM mespa_user WHERE id = $1 FOR UPDATE`,
      [input.userId],
    )
    const row = found.rows[0]
    if (!row || row.disabled_at || !row.mfa_secret) {
      throw new ErreurCommandePlanning('NOT_FOUND', 'enrôlement MFA introuvable')
    }
    if (!verifyTotp(row.mfa_secret, input.code, at.getTime())) {
      await appendAudit(client, {
        actorId: row.id,
        action: 'auth.mfa',
        entity: 'mespa_user',
        entityId: row.id,
        scope: `user:${row.id}`,
        correlationId: input.correlationId,
        result: 'refused',
        motive: 'Code MFA invalide',
        payload: {},
      })
      return null
    }
    const updated = await client.query<UserRow>(
      `UPDATE mespa_user SET mfa_enabled = TRUE, failed_attempts = 0, locked_until = NULL,
         lock_version = lock_version + 1
       WHERE id = $1 RETURNING ${USER_COLUMNS}`,
      [row.id],
    )
    await appendAudit(client, {
      actorId: row.id,
      action: 'auth.mfa',
      entity: 'mespa_user',
      entityId: row.id,
      scope: `user:${row.id}`,
      correlationId: input.correlationId,
      result: 'ok',
      motive: 'Enrôlement MFA validé',
      payload: {},
    })
    return mapUser(updated.rows[0]!)
  })
  if (!result) throw new ErreurCommandePlanning('UNAUTHENTICATED', 'code MFA invalide')
  return result
}

export async function lireUtilisateurActif(pool: Pool, userId: string): Promise<UtilisateurAuth | null> {
  const result = await pool.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM mespa_user WHERE id = $1 AND disabled_at IS NULL`,
    [userId],
  )
  return result.rows[0] ? mapUser(result.rows[0]) : null
}

export async function installationAMorcer(pool: Pool): Promise<boolean> {
  const result = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM mespa_user')
  return result.rows[0]!.count === 0
}

export async function avecClientAuth<T>(pool: Pool, action: (client: PoolClient) => Promise<T>): Promise<T> {
  return enTransaction(pool, action)
}
