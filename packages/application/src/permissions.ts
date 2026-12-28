// Autorisations par rôle et portée, avec refus par défaut (ADR 0010, SEC-01).
// Fonctions pures : aucune lecture base ici, les requêtes sont des entrées explicites.

export type ScopeKind = 'global' | 'site' | 'section' | 'resource'

export interface ScopeRef {
  kind: ScopeKind
  refId: string
}

export interface RoleAssignment {
  roleCode: string
  scope: ScopeRef
}

/** Table des permissions par rôle, fournie par la couche persistance. */
export type RolePermissions = Record<string, string[]>

/** Chaîne de parenté des portées : « section:id » → « site:id », « resource:id » → « section:id ». */
export type ScopeParents = (ref: ScopeRef) => ScopeRef | null

export interface AuthorizationInput {
  assignments: RoleAssignment[]
  rolePermissions: RolePermissions
  requiredPermission: string
  askedScope: ScopeRef
  parents: ScopeParents
}

export type AuthorizationResult =
  | { ok: true; viaRole: string }
  | { ok: false; reason: 'no-assignment' | 'permission-denied' | 'scope-outside-grant' }

/** Une portée accordée couvre la portée demandée si elle est égale ou parente. */
export function scopeCovers(grant: ScopeRef, asked: ScopeRef, parents: ScopeParents): boolean {
  if (grant.kind === 'global') return true
  if (asked.kind === 'global') return false
  let courante: ScopeRef | null = asked
  while (courante) {
    if (courante.kind === grant.kind && courante.refId === grant.refId) return true
    courante = parents(courante)
  }
  return false
}

/** Permissions effectives d'un utilisateur sur une portée demandée. */
export function effectivePermissions(
  assignments: RoleAssignment[],
  rolePermissions: RolePermissions,
  askedScope: ScopeRef,
  parents: ScopeParents,
): string[] {
  const perms = new Set<string>()
  for (const a of assignments) {
    if (!scopeCovers(a.scope, askedScope, parents)) continue
    for (const p of rolePermissions[a.roleCode] ?? []) perms.add(p)
  }
  return [...perms].sort()
}

/** Décision d'autorisation : refus par défaut, jamais d'exception silencieuse. */
export function authorize(input: AuthorizationInput): AuthorizationResult {
  const { assignments, rolePermissions, requiredPermission, askedScope, parents } = input
  const dansPerimetre = assignments.filter(a => scopeCovers(a.scope, askedScope, parents))
  if (dansPerimetre.length === 0) return { ok: false, reason: 'no-assignment' }
  for (const a of dansPerimetre) {
    if ((rolePermissions[a.roleCode] ?? []).includes(requiredPermission)) {
      return { ok: true, viaRole: a.roleCode }
    }
  }
  return { ok: false, reason: 'permission-denied' }
}

/** Un administrateur reste soumis aux portées : le rôle ne donne pas le site entier. */
export function isAdmin(assignments: RoleAssignment[]): boolean {
  return assignments.some(a => a.roleCode === 'admin')
}
