// Journal d'audit en ajout seul (SEC-01, docs/exploitation.md).
// Le port est une interface : l'adaptateur PostgreSQL vit dans packages/persistence.

export interface AuditEventInput {
  actorId: string | null
  action: string
  entity: string
  entityId?: string | null
  scope: string
  correlationId: string
  result: 'ok' | 'refused' | 'error'
  motive: string
  payload?: Record<string, unknown>
}

/** Port d'écriture du journal : une seule opération, jamais de mise à jour. */
export interface AuditPort {
  append(event: AuditEventInput): Promise<void>
}

/** Construit un événement d'audit validé ; l'acteur peut être absent pour les événements système. */
export function createAuditEvent(event: AuditEventInput): AuditEventInput & { payload: Record<string, unknown> } {
  if (!event.action || !event.entity || !event.scope || !event.correlationId || !event.motive) {
    throw new Error('événement d’audit incomplet : action, entité, portée, corrélation et motif sont requis')
  }
  return { ...event, payload: event.payload ?? {} }
}

export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.login.refused',
  'auth.mfa',
  'user.created',
  'user.disabled',
  'role.granted',
  'role.revoked',
  'work-order.created',
  'work-order.released',
  'plan.committed',
  'plan.moved',
  'lock.added',
  'lock.removed',
  'simulation.created',
  'simulation.applied',
  'simulation.discarded',
  'simulation.verification.refused',
  'profile.published',
  'profile.publish.refused',
  'version.restored',
  'export',
] as const

export type AuditAction = (typeof AUDIT_ACTIONS)[number]
