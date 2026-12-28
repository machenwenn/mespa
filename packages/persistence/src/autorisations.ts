import {
  authorize,
  effectivePermissions,
  type RoleAssignment,
  type RolePermissions,
  type ScopeKind,
  type ScopeParents,
  type ScopeRef,
} from '@mespa/application'
import type { PoolClient } from 'pg'

import { ErreurCommandePlanning } from './erreurs.js'

interface AuthorizationContext {
  assignments: RoleAssignment[]
  rolePermissions: RolePermissions
  parents: ScopeParents
}

async function contexteAutorisation(client: PoolClient, acteurId: string): Promise<AuthorizationContext> {
  const user = await client.query<{ disabled_at: Date | null }>(
    'SELECT disabled_at FROM mespa_user WHERE id = $1',
    [acteurId],
  )
  if (!user.rows[0] || user.rows[0].disabled_at) {
    throw new ErreurCommandePlanning('FORBIDDEN', 'compte utilisateur absent ou désactivé')
  }
  const assignments = await client.query<{ role_code: string; kind: ScopeKind; ref_id: string }>(
    `SELECT ur.role_code, s.kind, s.ref_id
     FROM user_role ur JOIN scope s ON s.id = ur.scope_id
     WHERE ur.user_id = $1`,
    [acteurId],
  )
  const permissions = await client.query<{ role_code: string; permission_code: string }>(
    'SELECT role_code, permission_code FROM role_permission',
  )
  const sections = await client.query<{ id: string; site_id: string }>('SELECT id, site_id FROM section')
  const resources = await client.query<{ id: string; section_id: string }>('SELECT id, section_id FROM resource')
  const sectionParent = new Map(sections.rows.map(row => [row.id, row.site_id]))
  const resourceParent = new Map(resources.rows.map(row => [row.id, row.section_id]))
  const rolePermissions: RolePermissions = {}
  for (const row of permissions.rows) {
    ;(rolePermissions[row.role_code] ??= []).push(row.permission_code)
  }
  const parents = (ref: ScopeRef): ScopeRef | null => {
    if (ref.kind === 'resource') {
      const sectionId = resourceParent.get(ref.refId)
      return sectionId ? { kind: 'section', refId: sectionId } : null
    }
    if (ref.kind === 'section') {
      const siteId = sectionParent.get(ref.refId)
      return siteId ? { kind: 'site', refId: siteId } : null
    }
    return null
  }
  return {
    assignments: assignments.rows.map(row => ({
      roleCode: row.role_code,
      scope: { kind: row.kind, refId: row.ref_id },
    })),
    rolePermissions,
    parents,
  }
}

export async function controlerDroitScope(
  client: PoolClient,
  acteurId: string,
  permission: string,
  askedScope: ScopeRef,
): Promise<void> {
  const context = await contexteAutorisation(client, acteurId)
  const decision = authorize({
    ...context,
    requiredPermission: permission,
    askedScope,
  })
  if (!decision.ok) {
    const scope = `${askedScope.kind}:${askedScope.refId}`
    throw new ErreurCommandePlanning('FORBIDDEN', `droit ${permission} refusé sur ${scope} (${decision.reason})`)
  }
}

export async function permissionsEffectivesScope(
  client: PoolClient,
  acteurId: string,
  askedScope: ScopeRef,
): Promise<string[]> {
  const context = await contexteAutorisation(client, acteurId)
  return effectivePermissions(context.assignments, context.rolePermissions, askedScope, context.parents)
}

export async function listerAffectationsUtilisateur(client: PoolClient, userId: string) {
  const result = await client.query<{
    role_code: string
    kind: ScopeKind
    ref_id: string
    granted_at: Date
  }>(
    `SELECT ur.role_code, s.kind, s.ref_id, ur.granted_at
     FROM user_role ur JOIN scope s ON s.id = ur.scope_id
     WHERE ur.user_id = $1 ORDER BY ur.granted_at, ur.role_code`,
    [userId],
  )
  return result.rows.map(row => ({
    roleCode: row.role_code,
    scope: { kind: row.kind, refId: row.ref_id } as ScopeRef,
    grantedAt: row.granted_at,
  }))
}
