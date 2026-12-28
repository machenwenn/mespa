import type { AdminCommand } from '@mespa/contracts'
import { generateTotpSecret, hashPassword, type ScopeRef } from '@mespa/application'
import type { Pool, PoolClient } from 'pg'

import { controlerDroitScope, listerAffectationsUtilisateur, permissionsEffectivesScope } from './autorisations.js'
import {
  executerCommandeAdmin,
  scopeUser,
  type CommandeAdminBase,
} from './commande-admin.js'
import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'

export type UserCreate = Extract<AdminCommand, { kind: 'user.create' }>
export type UserRoleGrant = Extract<AdminCommand, { kind: 'user.role.grant' }>
export type UserRoleRevoke = Extract<AdminCommand, { kind: 'user.role.revoke' }>
export type UserDisable = Extract<AdminCommand, { kind: 'user.disable' }>
export type UserMfaReset = Extract<AdminCommand, { kind: 'user.mfa.reset' }>

export interface NavigationEntry {
  roleCode: string
  scope: ScopeRef
  grantedAt: string
  label: string
  permissions: string[]
}

async function verifierScopeLocal(client: PoolClient, scope: ScopeRef): Promise<void> {
  if (scope.kind === 'global') throw new ErreurCommandePlanning('INVALID_CONTENT', 'une affectation globale est réservée à l’amorçage')
  const table = scope.kind === 'site' ? 'site' : scope.kind === 'section' ? 'section' : 'resource'
  const result = await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [scope.refId])
  if (!result.rows[0]) throw new ErreurCommandePlanning('NOT_FOUND', `portée ${scope.kind}:${scope.refId} introuvable`)
}

async function scopeId(client: PoolClient, scope: ScopeRef): Promise<string> {
  await verifierScopeLocal(client, scope)
  const result = await client.query<{ id: string }>(
    `INSERT INTO scope (kind, ref_id) VALUES ($1, $2)
     ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
    [scope.kind, scope.refId],
  )
  return result.rows[0]!.id
}

async function verifierDernierAdministrateur(client: PoolClient, userId: string, globalOnly = false): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(260027)')
  const target = await client.query<{ active_admin: boolean; global_admin: boolean }>(
    `SELECT
       EXISTS (
         SELECT 1 FROM user_role ur JOIN mespa_user u ON u.id = ur.user_id
         WHERE ur.user_id = $1 AND ur.role_code = 'admin' AND u.disabled_at IS NULL
       ) AS active_admin,
       EXISTS (
         SELECT 1 FROM user_role ur JOIN scope s ON s.id = ur.scope_id JOIN mespa_user u ON u.id = ur.user_id
         WHERE ur.user_id = $1 AND ur.role_code = 'admin' AND s.kind = 'global' AND u.disabled_at IS NULL
       ) AS global_admin`,
    [userId],
  )
  const row = target.rows[0]!
  if (!row.active_admin || (globalOnly && !row.global_admin)) return
  const globalReplacementRequired = globalOnly || row.global_admin
  const others = await client.query<{ count: number }>(
    `SELECT count(DISTINCT u.id)::int AS count
     FROM mespa_user u JOIN user_role ur ON ur.user_id = u.id
     JOIN scope s ON s.id = ur.scope_id
     WHERE ur.role_code = 'admin' AND u.disabled_at IS NULL AND u.id <> $1
       AND ($2 = FALSE OR s.kind = 'global')`,
    [userId, globalReplacementRequired],
  )
  if (others.rows[0]!.count === 0) {
    throw new ErreurCommandePlanning('CONFLICT', 'le dernier administrateur actif ne peut pas être désactivé ou privé de ses droits')
  }
}

export async function creerUtilisateurAdmin(pool: Pool, base: CommandeAdminBase, command: UserCreate) {
  const [passwordHash, mfaSecret] = await Promise.all([
    hashPassword(command.password),
    Promise.resolve(generateTotpSecret()),
  ])
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.users', client => scopeUser(client, base.acteurId), async client => {
    const targetScopeId = await scopeId(client, command.scope)
    const user = await client.query<{ id: string; lock_version: number }>(
      `INSERT INTO mespa_user (email, display_name, password_hash, mfa_secret, mfa_enabled)
       VALUES ($1, $2, $3, $4, FALSE) RETURNING id, lock_version`,
      [command.email, command.displayName, passwordHash, mfaSecret],
    )
    const userId = user.rows[0]!.id
    await client.query(
      'INSERT INTO user_role (user_id, role_code, scope_id, granted_by) VALUES ($1, $2, $3, $4)',
      [userId, command.roleCode, targetScopeId, base.acteurId],
    )
    return {
      result: { userId, version: user.rows[0]!.lock_version },
      entity: 'mespa_user',
      entityId: userId,
      auditPayload: { roleCode: command.roleCode, scope: command.scope },
      invalidateSimulations: false,
    }
  })
}

async function verifierVersionUtilisateur(client: PoolClient, userId: string, expectedVersion: number): Promise<void> {
  const current = await client.query<{ lock_version: number }>(
    'SELECT lock_version FROM mespa_user WHERE id = $1 FOR UPDATE',
    [userId],
  )
  if (!current.rows[0]) throw new ErreurCommandePlanning('NOT_FOUND', 'utilisateur introuvable')
  if (current.rows[0].lock_version !== expectedVersion) {
    throw new ErreurCommandePlanning('VERSION_STALE', 'la version du compte a changé')
  }
}

export async function attribuerRoleAdmin(pool: Pool, base: CommandeAdminBase, command: UserRoleGrant) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.users', client => scopeUser(client, command.userId), async client => {
    await verifierVersionUtilisateur(client, command.userId, command.expectedVersion)
    const targetScopeId = await scopeId(client, command.scope)
    await client.query(
      `INSERT INTO user_role (user_id, role_code, scope_id, granted_by)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [command.userId, command.roleCode, targetScopeId, base.acteurId],
    )
    const updated = await client.query<{ lock_version: number }>(
      'UPDATE mespa_user SET lock_version = lock_version + 1 WHERE id = $1 RETURNING lock_version',
      [command.userId],
    )
    return {
      result: { userId: command.userId, version: updated.rows[0]!.lock_version },
      entity: 'user_role',
      entityId: command.userId,
      auditPayload: { roleCode: command.roleCode, scope: command.scope },
      invalidateSimulations: false,
    }
  })
}

export async function revoquerRoleAdmin(pool: Pool, base: CommandeAdminBase, command: UserRoleRevoke) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.users', client => scopeUser(client, command.userId), async client => {
    await verifierVersionUtilisateur(client, command.userId, command.expectedVersion)
    await verifierScopeLocal(client, command.scope)
    if (command.roleCode === 'admin') await verifierDernierAdministrateur(client, command.userId)
    const result = await client.query(
      `DELETE FROM user_role ur USING scope s
       WHERE ur.scope_id = s.id AND ur.user_id = $1 AND ur.role_code = $2
         AND s.kind = $3 AND s.ref_id = $4`,
      [command.userId, command.roleCode, command.scope.kind, command.scope.refId],
    )
    if (result.rowCount === 0) throw new ErreurCommandePlanning('NOT_FOUND', 'affectation de rôle introuvable')
    const updated = await client.query<{ lock_version: number }>(
      'UPDATE mespa_user SET lock_version = lock_version + 1 WHERE id = $1 RETURNING lock_version',
      [command.userId],
    )
    await client.query('UPDATE auth_session SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL', [command.userId, base.at ?? new Date()])
    return {
      result: { userId: command.userId, version: updated.rows[0]!.lock_version },
      entity: 'user_role',
      entityId: command.userId,
      auditPayload: { roleCode: command.roleCode, scope: command.scope },
      invalidateSimulations: false,
    }
  })
}

export async function desactiverUtilisateurAdmin(pool: Pool, base: CommandeAdminBase, command: UserDisable) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.users', client => scopeUser(client, command.userId), async client => {
    const current = await client.query<{ lock_version: number }>(
      'SELECT lock_version FROM mespa_user WHERE id = $1 FOR UPDATE',
      [command.userId],
    )
    if (!current.rows[0]) throw new ErreurCommandePlanning('NOT_FOUND', 'utilisateur introuvable')
    if (current.rows[0].lock_version !== command.expectedVersion) {
      throw new ErreurCommandePlanning('VERSION_STALE', 'la version du compte a changé')
    }
    if (command.disabled) await verifierDernierAdministrateur(client, command.userId)
    const updated = await client.query<{ lock_version: number }>(
      `UPDATE mespa_user SET disabled_at = $2, lock_version = lock_version + 1
       WHERE id = $1 RETURNING lock_version`,
      [command.userId, command.disabled ? base.at ?? new Date() : null],
    )
    if (command.disabled) {
      await client.query('UPDATE auth_session SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL', [command.userId, base.at ?? new Date()])
    }
    return {
      result: { userId: command.userId, version: updated.rows[0]!.lock_version },
      entity: 'mespa_user',
      entityId: command.userId,
      auditPayload: { disabled: command.disabled },
      invalidateSimulations: false,
    }
  })
}

export async function reinitialiserMfaAdmin(pool: Pool, base: CommandeAdminBase, command: UserMfaReset) {
  const mfaSecret = generateTotpSecret()
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.users', client => scopeUser(client, command.userId), async client => {
    const current = await client.query<{ lock_version: number; mfa_enabled: boolean }>(
      'SELECT lock_version, mfa_enabled FROM mespa_user WHERE id = $1 FOR UPDATE',
      [command.userId],
    )
    if (!current.rows[0]) throw new ErreurCommandePlanning('NOT_FOUND', 'utilisateur introuvable')
    if (current.rows[0].lock_version !== command.expectedVersion) {
      throw new ErreurCommandePlanning('VERSION_STALE', 'la version du compte a changé')
    }
    if (current.rows[0].mfa_enabled) await verifierDernierAdministrateur(client, command.userId)
    const updated = await client.query<{ lock_version: number }>(
      `UPDATE mespa_user SET mfa_secret = $2, mfa_enabled = FALSE,
         failed_attempts = 0, locked_until = NULL, lock_version = lock_version + 1
       WHERE id = $1 RETURNING lock_version`,
      [command.userId, mfaSecret],
    )
    await client.query('UPDATE auth_session SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL', [command.userId, base.at ?? new Date()])
    return {
      result: { userId: command.userId, version: updated.rows[0]!.lock_version },
      entity: 'mespa_user',
      entityId: command.userId,
      auditPayload: { mfaReset: true },
      invalidateSimulations: false,
    }
  })
}

export async function listerUtilisateursAdmin(pool: Pool, acteurId: string, sectionId?: string, siteScopeId?: string) {
  return enTransaction(pool, async client => {
    const askedScope = sectionId
      ? { kind: 'section' as const, refId: sectionId }
      : siteScopeId
        ? { kind: 'site' as const, refId: siteScopeId }
        : { kind: 'global' as const, refId: '00000000-0000-0000-0000-000000000000' }
    await controlerDroitScope(client, acteurId, 'admin.users', askedScope)
    let siteId: string | null = siteScopeId ?? null
    let resourceIds = new Set<string>()
    const sectionIds = new Set<string>()
    if (sectionId) {
      sectionIds.add(sectionId)
      siteId = (await client.query<{ site_id: string }>('SELECT site_id FROM section WHERE id = $1', [sectionId])).rows[0]?.site_id ?? null
      resourceIds = new Set((await client.query<{ id: string }>(
        'SELECT id FROM resource WHERE section_id = $1',
        [sectionId],
      )).rows.map(row => row.id))
    } else if (siteId) {
      for (const row of (await client.query<{ id: string }>('SELECT id FROM section WHERE site_id = $1', [siteId])).rows) sectionIds.add(row.id)
      resourceIds = new Set((await client.query<{ id: string }>(
        'SELECT r.id FROM resource r JOIN section sec ON sec.id = r.section_id WHERE sec.site_id = $1',
        [siteId],
      )).rows.map(row => row.id))
    }
    const users = sectionId || siteScopeId
      ? await client.query<{ id: string; email: string; display_name: string; disabled_at: Date | null; lock_version: number }>(
          `SELECT DISTINCT u.id, u.email, u.display_name, u.disabled_at, u.lock_version
           FROM mespa_user u JOIN user_role ur ON ur.user_id = u.id JOIN scope s ON s.id = ur.scope_id
           WHERE (s.kind = 'site' AND s.ref_id = $1)
              OR (s.kind = 'section' AND s.ref_id = ANY($2::uuid[]))
              OR (s.kind = 'resource' AND s.ref_id = ANY($3::uuid[]))
           ORDER BY u.email`,
          [siteId, [...sectionIds], [...resourceIds]],
        )
      : await client.query<{ id: string; email: string; display_name: string; disabled_at: Date | null; lock_version: number }>(
          'SELECT id, email, display_name, disabled_at, lock_version FROM mespa_user ORDER BY email',
        )
    const result = []
    for (const user of users.rows) {
      const assignments = await listerAffectationsUtilisateur(client, user.id)
      const assignmentViews = []
      for (const assignment of assignments) {
        const visible = (!sectionId && !siteScopeId) ||
          (assignment.scope.kind === 'site' && assignment.scope.refId === siteId) ||
          (assignment.scope.kind === 'section' && sectionIds.has(assignment.scope.refId)) ||
          (assignment.scope.kind === 'resource' && resourceIds.has(assignment.scope.refId))
        if (!visible) continue
        assignmentViews.push({
          ...assignment,
          grantedAt: assignment.grantedAt.toISOString(),
          permissions: await permissionsEffectivesScope(client, user.id, sectionId || siteScopeId ? askedScope : assignment.scope),
        })
      }
      result.push({
        userId: user.id,
        email: user.email,
        displayName: user.display_name,
        disabledAt: user.disabled_at?.toISOString() ?? null,
        lockVersion: user.lock_version,
        assignments: assignmentViews,
      })
    }
    return result
  })
}

export async function lireNavigationUtilisateur(pool: Pool, userId: string) {
  return enTransaction(pool, async client => {
    const assignments = await listerAffectationsUtilisateur(client, userId)
    const entries: NavigationEntry[] = []
    for (const assignment of assignments) {
      const permissions = await permissionsEffectivesScope(client, userId, assignment.scope)
      if (permissions.length === 0) continue
      let label = 'Installation locale'
      if (assignment.scope.kind === 'site') {
        const result = await client.query<{ code: string }>('SELECT code FROM site WHERE id = $1', [assignment.scope.refId])
        label = result.rows[0]?.code ?? assignment.scope.refId
      } else if (assignment.scope.kind === 'section') {
        const result = await client.query<{ code: string; name: string }>('SELECT code, name FROM section WHERE id = $1', [assignment.scope.refId])
        label = result.rows[0] ? `${result.rows[0].code} — ${result.rows[0].name}` : assignment.scope.refId
      } else if (assignment.scope.kind === 'resource') {
        const result = await client.query<{ code: string }>('SELECT code FROM resource WHERE id = $1', [assignment.scope.refId])
        label = result.rows[0]?.code ?? assignment.scope.refId
      }
      entries.push({ ...assignment, grantedAt: assignment.grantedAt.toISOString(), label, permissions })
    }
    return entries
  })
}
