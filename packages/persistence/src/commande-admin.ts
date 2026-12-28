import type { ScopeRef } from '@mespa/application'
import type { Pool, PoolClient } from 'pg'

import { controlerDroitScope } from './autorisations.js'
import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'
import {
  appendAudit,
  appendOutbox,
  enregistrerRecu,
  tracerRefus,
  traduireErreurPg,
  verifierRecu,
} from './planning.js'

export interface CommandeAdminBase {
  acteurId: string
  correlationId: string
  cleIdempotence: string
  reason: string
  at?: Date
}

export interface ResultatCommandeAdmin {
  rejoue: boolean
  simulationsInvalidees: number
}

interface ActionAdmin<T> {
  result: T
  entity: string
  entityId?: string | null
  sectionIds?: string[]
  auditPayload?: Record<string, unknown>
  invalidateSimulations?: boolean
}

function scopeTexte(scope: ScopeRef): string {
  return `${scope.kind}:${scope.refId}`
}

export async function executerCommandeAdmin<T extends object>(
  pool: Pool,
  base: CommandeAdminBase,
  command: string,
  content: unknown,
  permission: string,
  scope: ScopeRef | ((client: PoolClient) => Promise<ScopeRef>),
  action: (client: PoolClient) => Promise<ActionAdmin<T>>,
): Promise<T & ResultatCommandeAdmin> {
  let scopeCourant = 'global:inconnu'
  try {
    return await enTransaction(pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [base.acteurId, base.cleIdempotence])
      const askedScope = typeof scope === 'function' ? await scope(client) : scope
      scopeCourant = scopeTexte(askedScope)
      await controlerDroitScope(client, base.acteurId, permission, askedScope)
      const receipt = await verifierRecu(client, base.acteurId, base.cleIdempotence, command, content)
      if (receipt) return { ...(receipt as T & Omit<ResultatCommandeAdmin, 'rejoue'>), rejoue: true }
      const produced = await action(client)
      const sectionIds = [...new Set(produced.sectionIds ?? [])].sort()
      let simulationsInvalidees = 0
      let simulationIds: string[] = []
      let staleRows: { id: string; section_id: string }[] = []
      if (produced.invalidateSimulations !== false && sectionIds.length > 0) {
        const stale = await client.query<{ id: string; section_id: string }>(
          `UPDATE simulation SET cycle = 'STALE', updated_at = $2
           WHERE section_id = ANY($1::uuid[]) AND cycle = 'DRAFT' RETURNING id, section_id`,
          [sectionIds, base.at ?? new Date()],
        )
        staleRows = stale.rows
        simulationIds = staleRows.map(row => row.id)
        simulationsInvalidees = simulationIds.length
        if (simulationIds.length > 0) {
          await client.query(
            `UPDATE job SET state = 'CANCELLED', finished_at = $2, updated_at = $2
             WHERE simulation_id = ANY($1::uuid[]) AND state = 'QUEUED'`,
            [simulationIds, base.at ?? new Date()],
          )
        }
      }
      const stored = { ...produced.result, simulationsInvalidees } as T & Omit<ResultatCommandeAdmin, 'rejoue'>
      await appendAudit(client, {
        actorId: base.acteurId,
        action: command,
        entity: produced.entity,
        entityId: produced.entityId ?? null,
        scope: scopeCourant,
        correlationId: base.correlationId,
        result: 'ok',
        motive: base.reason,
        payload: produced.auditPayload ?? {},
      })
      for (const sectionId of sectionIds) {
        if (staleRows.some(row => row.section_id === sectionId)) {
          await appendOutbox(client, sectionId, 'simulation.stale', {
            simulationIds: staleRows.filter(row => row.section_id === sectionId).map(row => row.id),
            correlationId: base.correlationId,
            reason: base.reason,
          })
        }
      }
      await enregistrerRecu(client, base.acteurId, base.cleIdempotence, command, content, stored)
      return { ...stored, rejoue: false }
    })
  } catch (error) {
    const translated = traduireErreurPg(error)
    await tracerRefus(pool, {
      acteurId: base.acteurId,
      action: `${command}.refused`,
      entity: 'administration',
      entityId: null,
      scope: scopeCourant,
      correlationId: base.correlationId,
    }, translated)
    throw translated
  }
}

export async function scopeSite(client: PoolClient, siteId: string): Promise<ScopeRef> {
  const result = await client.query('SELECT 1 FROM site WHERE id = $1', [siteId])
  if (!result.rows[0]) throw new ErreurCommandePlanning('NOT_FOUND', `site ${siteId} introuvable`)
  return { kind: 'site', refId: siteId }
}

export async function scopeSection(client: PoolClient, sectionId: string): Promise<ScopeRef> {
  const result = await client.query('SELECT 1 FROM section WHERE id = $1', [sectionId])
  if (!result.rows[0]) throw new ErreurCommandePlanning('NOT_FOUND', `section ${sectionId} introuvable`)
  return { kind: 'section', refId: sectionId }
}

export async function scopeResource(client: PoolClient, resourceId: string): Promise<ScopeRef> {
  const result = await client.query<{ section_id: string }>(
    'SELECT section_id FROM resource WHERE id = $1',
    [resourceId],
  )
  const row = result.rows[0]
  if (!row) throw new ErreurCommandePlanning('NOT_FOUND', `ressource ${resourceId} introuvable`)
  return { kind: 'resource', refId: resourceId }
}

export async function scopeWorkOrder(client: PoolClient, workOrderId: string): Promise<ScopeRef> {
  const result = await client.query<{ section_id: string }>(
    'SELECT section_id FROM work_order WHERE id = $1',
    [workOrderId],
  )
  const row = result.rows[0]
  if (!row) throw new ErreurCommandePlanning('NOT_FOUND', `OF ${workOrderId} introuvable`)
  return { kind: 'section', refId: row.section_id }
}

export async function scopeOperation(client: PoolClient, operationId: string): Promise<ScopeRef> {
  const result = await client.query<{ section_id: string }>(
    "SELECT section_id FROM operation_identity WHERE id = $1 AND kind = 'STANDARD'",
    [operationId],
  )
  const row = result.rows[0]
  if (!row?.section_id) throw new ErreurCommandePlanning('NOT_FOUND', `opération ${operationId} introuvable`)
  return { kind: 'section', refId: row.section_id }
}

export async function scopeCalendar(client: PoolClient, calendarId: string): Promise<ScopeRef> {
  const result = await client.query<{ site_id: string }>(
    'SELECT site_id FROM calendar WHERE id = $1',
    [calendarId],
  )
  const row = result.rows[0]
  if (!row) throw new ErreurCommandePlanning('NOT_FOUND', `calendrier ${calendarId} introuvable`)
  return { kind: 'site', refId: row.site_id }
}

export async function scopeRouting(client: PoolClient, routingId: string): Promise<ScopeRef> {
  const result = await client.query<{ site_id: string }>(
    `SELECT a.site_id FROM routing g
     JOIN article_revision ar ON ar.id = g.article_revision_id
     JOIN article a ON a.id = ar.article_id WHERE g.id = $1`,
    [routingId],
  )
  const row = result.rows[0]
  if (!row) throw new ErreurCommandePlanning('NOT_FOUND', `gamme ${routingId} introuvable`)
  return { kind: 'site', refId: row.site_id }
}

export async function scopeUser(client: PoolClient, userId: string): Promise<ScopeRef> {
  const result = await client.query('SELECT 1 FROM mespa_user WHERE id = $1', [userId])
  if (!result.rows[0]) throw new ErreurCommandePlanning('NOT_FOUND', `utilisateur ${userId} introuvable`)
  return { kind: 'global', refId: '00000000-0000-0000-0000-000000000000' }
}
