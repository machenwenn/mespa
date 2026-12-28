import type { AdminCommand } from '@mespa/contracts'
import {
  calculerChargeDetaillee,
  resteAFaire,
  VERSION_REGLE_CHARGE,
  type ChargeInput,
  type DefinitionGamme,
} from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { controlerDroitScope } from './autorisations.js'
import {
  executerCommandeAdmin,
  scopeOperation,
  scopeRouting,
  scopeSection,
  scopeSite,
  scopeWorkOrder,
  type CommandeAdminBase,
} from './commande-admin.js'
import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'
import {
  creerBrouillonGammeDansTransaction,
  ErreurGamme,
  lireDefinitionGamme,
  publierBrouillonGammeDansTransaction,
} from './gammes.js'
import {
  creerOFTx,
  libererOFTx,
  saisirAvancementOperationTx,
} from './of.js'
import { verrouillerPerimetreSections } from './verrous.js'

export type RoutingDraft = Extract<AdminCommand, { kind: 'routing.draft' }>
export type RoutingPublish = Extract<AdminCommand, { kind: 'routing.publish' }>
export type WorkOrderCreate = Extract<AdminCommand, { kind: 'work-order.create' }>
export type WorkOrderRelease = Extract<AdminCommand, { kind: 'work-order.release' }>
export type WorkOrderProgress = Extract<AdminCommand, { kind: 'work-order.progress' }>

function chargesDefinition(definition: DefinitionGamme, quantity: number) {
  return definition.steps.map(step => {
    const detail = calculerChargeDetaillee({
      quantity,
      quantityReference: step.quantityReference,
      rawTimeSeconds: step.rawTimeSeconds,
      setupSeconds: step.setupSeconds,
      startupSeconds: step.startupSeconds,
      efficiencyRatio: step.efficiencyRatio,
    })
    return {
      code: step.code,
      position: step.position,
      totalSeconds: detail.totalSeconds,
      setupSeconds: detail.setupSeconds,
      startupSeconds: detail.startupSeconds,
      runSeconds: detail.runSeconds,
      ruleVersion: detail.ruleVersion,
    }
  })
}

async function sourceLiberation(client: PoolClient, workOrderId: string, forUpdate = false) {
  const result = await client.query<{
    id: string
    section_id: string
    state: string
    quantity: string
    unit: string
    lock_version: number
    article_revision_id: string | null
    routing_id: string | null
    revision_code: string | null
    revision_version: number | null
    published_routing_id: string | null
  }>(
    `SELECT w.id, w.section_id, w.state, w.quantity, w.unit, w.lock_version,
       w.article_revision_id, w.routing_id, ar.code AS revision_code, ar.version AS revision_version,
       g.id AS published_routing_id
     FROM work_order w
     LEFT JOIN article_revision ar ON ar.id = w.article_revision_id
     LEFT JOIN routing g ON g.id = COALESCE(
       w.routing_id,
       (SELECT candidate.id FROM routing candidate
        WHERE candidate.article_revision_id = ar.id AND candidate.status = 'PUBLISHED' LIMIT 1)
     )
     WHERE w.id = $1 ${forUpdate ? 'FOR UPDATE OF w' : ''}`,
    [workOrderId],
  )
  const row = result.rows[0]
  if (!row) throw new ErreurCommandePlanning('NOT_FOUND', `OF ${workOrderId} introuvable`)
  if (!row.article_revision_id || !row.published_routing_id || !row.revision_code || !row.revision_version) {
    throw new ErreurGamme('aucune gamme publiée ne correspond à cet OF', [{ code: 'GAMME_ABSENTE', detail: 'publication requise' }])
  }
  const definition = await lireDefinitionGamme(client, row.published_routing_id)
  if (definition.revisionCode !== row.revision_code || definition.revisionVersion !== row.revision_version) {
    throw new ErreurGamme('la révision publiée a changé : nouvelle prévisualisation requise')
  }
  return { row, definition }
}

export async function previsualiserLiberationOFAdmin(
  pool: Pool,
  input: { acteurId: string; workOrderId: string },
) {
  return enTransaction(pool, async client => {
    const scope = await scopeWorkOrder(client, input.workOrderId)
    await controlerDroitScope(client, input.acteurId, 'work-order.read', scope)
    const { row, definition } = await sourceLiberation(client, input.workOrderId)
    const quantity = Number(row.quantity)
    const operations = chargesDefinition(definition, quantity)
    return {
      workOrderId: row.id,
      routingId: definition.routingId,
      gammeRevision: definition.revisionCode,
      gammeVersion: definition.revisionVersion,
      quantity,
      unit: row.unit,
      version: row.lock_version,
      operations,
      totalSeconds: operations.reduce((total, operation) => total + operation.totalSeconds, 0),
    }
  })
}

export async function enregistrerBrouillonGammeAdmin(pool: Pool, base: CommandeAdminBase, command: RoutingDraft) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.routing.write', client => scopeSite(client, command.siteId), async client => {
    const draft = await creerBrouillonGammeDansTransaction(client, {
      siteId: command.siteId,
      articleCode: command.articleCode,
      unit: command.unit,
      revisionCode: command.revisionCode,
      revisionVersion: command.revisionVersion,
      routingCode: command.routingCode,
      routingVersion: command.routingVersion,
      validFrom: command.validFrom ? new Date(command.validFrom) : undefined,
      validTo: command.validTo ? new Date(command.validTo) : undefined,
      steps: command.steps,
    })
    return {
      result: draft,
      entity: 'routing',
      entityId: draft.routingId,
      auditPayload: { articleCode: command.articleCode, revision: command.revisionCode, stepCount: command.steps.length },
      invalidateSimulations: false,
    }
  })
}

export async function publierGammeAdmin(pool: Pool, base: CommandeAdminBase, command: RoutingPublish) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.routing.write', client => scopeRouting(client, command.routingId), async client => {
    const sections = await client.query<{ section_id: string; site_id: string }>(
      `SELECT sec.id AS section_id, sec.site_id FROM routing g
       JOIN article_revision ar ON ar.id = g.article_revision_id
       JOIN article a ON a.id = ar.article_id
       JOIN section sec ON sec.site_id = a.site_id WHERE g.id = $1`,
      [command.routingId],
    )
    const sectionIds = sections.rows.map(row => row.section_id)
    await verrouillerPerimetreSections(client, sectionIds)
    const published = await publierBrouillonGammeDansTransaction(client, command.routingId, command.expectedVersion, base.at)
    return {
      result: published,
      entity: 'routing',
      entityId: command.routingId,
      sectionIds,
      auditPayload: { revisionId: published.articleRevisionId, status: published.status },
      invalidateSimulations: false,
    }
  })
}

export async function creerOFAdmin(pool: Pool, base: CommandeAdminBase, command: WorkOrderCreate) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'work-order.create', client => scopeSection(client, command.sectionId), async client => {
    await verrouillerPerimetreSections(client, [command.sectionId])
    const routing = await client.query<{ id: string }>(
      "SELECT id FROM routing WHERE article_revision_id = $1 AND status = 'PUBLISHED'",
      [command.articleRevisionId],
    )
    if (!routing.rows[0]) throw new ErreurGamme('la révision article ne possède aucune gamme publiée')
    const at = base.at ?? new Date()
    const order = await creerOFTx(client, command.sectionId, {
      quantity: command.quantity,
      unit: command.unit,
      dueAt: command.dueAt ? new Date(command.dueAt) : undefined,
      articleRevisionId: command.articleRevisionId,
      ref: command.externalRef ? {
        source: command.externalRef.source,
        number: command.externalRef.number,
        sequence: command.externalRef.sequence,
        observedAt: at,
      } : undefined,
    })
    await client.query(
      `UPDATE work_order SET routing_id = $2, created_at = $3, updated_at = $3,
         urgency_declared = $4, urgency_motive = $5, urgency_author_id = $6,
         urgency_weight = $7, urgency_valid_until = $8
       WHERE id = $1`,
      [
        order.id,
        routing.rows[0].id,
        at,
        command.urgency !== undefined,
        command.urgency?.motive ?? null,
        command.urgency ? base.acteurId : null,
        command.urgency?.weight ?? null,
        command.urgency?.validUntil ? new Date(command.urgency.validUntil) : null,
      ],
    )
    return {
      result: { workOrderId: order.id, routingId: routing.rows[0].id, state: order.state, version: order.lockVersion },
      entity: 'work_order',
      entityId: order.id,
      sectionIds: [command.sectionId],
      auditPayload: { reference: command.externalRef?.number, routingId: routing.rows[0].id },
      invalidateSimulations: false,
    }
  })
}

export async function libererOFAdmin(pool: Pool, base: CommandeAdminBase, command: WorkOrderRelease) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'work-order.release', client => scopeWorkOrder(client, command.workOrderId), async client => {
    const section = await client.query<{ section_id: string }>(
      'SELECT section_id FROM work_order WHERE id = $1',
      [command.workOrderId],
    )
    await verrouillerPerimetreSections(client, [section.rows[0]!.section_id])
    const { row, definition } = await sourceLiberation(client, command.workOrderId, true)
    if (row.lock_version !== command.expectedVersion) {
      throw new ErreurCommandePlanning('VERSION_STALE', `version attendue ${command.expectedVersion}, version courante ${row.lock_version}`)
    }
    const quantity = Number(row.quantity)
    const operations = chargesDefinition(definition, quantity)
    const released = await libererOFTx(client, command.workOrderId, {
      routingId: definition.routingId,
      gammeRevision: definition.revisionCode,
      gammeVersion: definition.revisionVersion,
      quantite: quantity,
      unite: row.unit,
      versionCalcul: VERSION_REGLE_CHARGE,
    }, { at: base.at })
    const updated = await client.query<{ lock_version: number }>(
      'UPDATE work_order SET lock_version = lock_version + 1, updated_at = $2 WHERE id = $1 RETURNING lock_version',
      [command.workOrderId, base.at ?? new Date()],
    )
    return {
      result: {
        workOrderId: command.workOrderId,
        operationIds: released.operationIds,
        operations,
        totalSeconds: operations.reduce((total, operation) => total + operation.totalSeconds, 0),
        version: updated.rows[0]!.lock_version,
      },
      entity: 'work_order',
      entityId: command.workOrderId,
      sectionIds: [row.section_id],
      auditPayload: { routingId: definition.routingId, operationCount: released.operationIds.length },
    }
  })
}

export async function saisirAvancementAdmin(pool: Pool, base: CommandeAdminBase, command: WorkOrderProgress) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'work-order.progress', client => scopeOperation(client, command.operationId), async client => {
    const found = await client.query<{ section_id: string }>(
      'SELECT section_id FROM operation_identity WHERE id = $1',
      [command.operationId],
    )
    const sectionId = found.rows[0]!.section_id
    await verrouillerPerimetreSections(client, [sectionId])
    const current = await client.query<{
      work_order_id: string
      order_quantity: string
      unit: string
      duration_seconds: number
      quantity_reference: string
      quantity_unit: string
      raw_time_seconds: string
      setup_seconds: string
      startup_seconds: string
      efficiency_ratio: string
      lock_version: number
    }>(
      `SELECT o.work_order_id, w.quantity AS order_quantity, w.unit, o.duration_seconds,
         o.quantity_reference, o.quantity_unit, o.raw_time_seconds, o.setup_seconds,
         o.startup_seconds, o.efficiency_ratio, os.lock_version
       FROM work_order_operation o
       JOIN work_order w ON w.id = o.work_order_id
       JOIN work_order_operation_state os ON os.operation_id = o.operation_id
       WHERE o.operation_id = $1 FOR UPDATE OF os, w`,
      [command.operationId],
    )
    const row = current.rows[0]
    if (!row) throw new ErreurCommandePlanning('NOT_FOUND', 'opération ou état introuvable')
    if (row.lock_version !== command.expectedVersion) {
      throw new ErreurCommandePlanning('VERSION_STALE', `version attendue ${command.expectedVersion}, version courante ${row.lock_version}`)
    }
    if (command.resteAFaire !== undefined && command.resteAFaire > row.duration_seconds) {
      throw new ErreurCommandePlanning('INVALID_CONTENT', 'le reste validé ne peut pas dépasser la charge figée')
    }
    const quantity = Number(row.order_quantity)
    const chargeInput: ChargeInput = {
      quantity,
      quantityUnit: row.unit,
      quantityReference: Number(row.quantity_reference),
      quantityReferenceUnit: row.quantity_unit,
      rawTimeSeconds: Number(row.raw_time_seconds),
      setupSeconds: Number(row.setup_seconds),
      startupSeconds: Number(row.startup_seconds),
      efficiencyRatio: Number(row.efficiency_ratio),
    }
    const detailCharge = calculerChargeDetaillee(chargeInput)
    if (detailCharge.totalSeconds !== row.duration_seconds) {
      throw new ErreurCommandePlanning('CONFLICT', 'le détail de charge ne concorde plus avec l’instantané figé')
    }
    const at = new Date(command.at)
    const reste = resteAFaire({
      chargeTotaleSecondes: row.duration_seconds,
      quantiteCommande: quantity,
      quantiteDejaRealisee: command.quantityConforme,
      phasesRealisees: command.completedPhases,
      plagesOuvertes: [],
      debutTravailUtcMs: command.workStartedAt ? Date.parse(command.workStartedAt) : at.getTime(),
      chargeInput,
      detailCharge,
      utiliserQuantiteRestante: command.resteAFaire === undefined,
      occupationIncertaine: command.occupied === true && command.occupancyCertain === false,
    }, {
      quantiteConforme: command.quantityConforme,
      resteAFaireValide: command.resteAFaire,
      horodatageUtcMs: at.getTime(),
    })
    const version = await saisirAvancementOperationTx(client, command.operationId, {
      quantityConforme: command.quantityConforme,
      resteAFaire: command.resteAFaire,
      at,
      motive: command.reason,
      completedPhases: command.completedPhases,
      occupied: command.occupied,
      occupancyCertain: command.occupancyCertain,
      workStartedAt: command.workStartedAt ? new Date(command.workStartedAt) : undefined,
      remainingOrigin: reste.origine,
      computedRemainingSeconds: reste.secondes,
    })
    await client.query(
      `UPDATE work_order SET state = 'IN_PROGRESS', lock_version = lock_version + 1, updated_at = $2
       WHERE id = $1 AND state = 'RELEASED'`,
      [row.work_order_id, base.at ?? new Date()],
    )
    return {
      result: {
        operationId: command.operationId,
        version,
        remainingSeconds: reste.secondes,
        origin: reste.origine,
        reservationConservee: reste.reservationConservee ?? false,
      },
      entity: 'work_order_operation_state',
      entityId: command.operationId,
      sectionIds: [sectionId],
      auditPayload: { origin: reste.origine, remainingSeconds: reste.secondes },
    }
  })
}

function cursorOffset(cursor: string | undefined): number {
  if (!cursor) return 0
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { offset?: unknown }
    if (!Number.isSafeInteger(value.offset) || (value.offset as number) < 0) throw new Error('curseur invalide')
    return value.offset as number
  } catch {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'curseur de pagination invalide')
  }
}

function nextCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset })).toString('base64url')
}

export async function listerOFAdmin(
  pool: Pool,
  input: {
    acteurId: string
    sectionId: string
    search?: string
    cursor?: string
    limit?: number
    includeHistory?: boolean
  },
) {
  return enTransaction(pool, async client => {
    await controlerDroitScope(client, input.acteurId, 'work-order.read', { kind: 'section', refId: input.sectionId })
    const offset = cursorOffset(input.cursor)
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 100)
    const params: (string | number)[] = [input.sectionId]
    let where = 'w.section_id = $1'
    if (!input.includeHistory) where += " AND w.state IN ('DRAFT', 'RELEASED', 'IN_PROGRESS')"
    if (input.search) {
      params.push(`%${input.search}%`)
      where += ` AND EXISTS (
        SELECT 1 FROM work_order_external_ref e WHERE e.work_order_id = w.id AND e.number ILIKE $${params.length}
      )`
    }
    const total = await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM work_order w WHERE ${where}`, params)
    const pageParams = [...params, limit, offset]
    const result = await client.query<{
      id: string
      section_id: string
      state: string
      quantity: string
      unit: string
      due_at: Date | null
      created_at: Date
      lock_version: number
      refs: { source: string; number: string; sequence: string | null }[] | null
      gamme_revision: string | null
      gamme_version: number | null
      operation_count: number
      total_seconds: number
      remaining_seconds: number
    }>(
      `SELECT w.id, w.section_id, w.state, w.quantity, w.unit, w.due_at, w.created_at, w.lock_version,
         (SELECT json_agg(json_build_object('source', e.source, 'number', e.number, 'sequence', e.sequence) ORDER BY e.observed_at)
          FROM work_order_external_ref e WHERE e.work_order_id = w.id) AS refs,
         s.gamme_revision, s.gamme_version,
         count(o.operation_id)::int AS operation_count,
         COALESCE(sum(o.duration_seconds), 0)::int AS total_seconds,
         COALESCE(sum(COALESCE(os.remaining_seconds, o.duration_seconds)), 0)::int AS remaining_seconds
       FROM work_order w
       LEFT JOIN work_order_snapshot s ON s.work_order_id = w.id
       LEFT JOIN operation_identity i ON i.work_order_id = w.id AND i.kind = 'STANDARD'
       LEFT JOIN work_order_operation o ON o.operation_id = i.id
       LEFT JOIN work_order_operation_state os ON os.operation_id = o.operation_id
       WHERE ${where}
       GROUP BY w.id, s.gamme_revision, s.gamme_version
       ORDER BY w.created_at, w.id
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      pageParams,
    )
    const items = result.rows.map(row => ({
      workOrderId: row.id,
      sectionId: row.section_id,
      state: row.state,
      quantity: Number(row.quantity),
      unit: row.unit,
      dueAt: row.due_at?.toISOString() ?? null,
      createdAt: row.created_at.toISOString(),
      lockVersion: row.lock_version,
      references: row.refs ?? [],
      gammeRevision: row.gamme_revision,
      gammeVersion: row.gamme_version,
      operationCount: row.operation_count,
      totalSeconds: row.total_seconds,
      remainingSeconds: row.remaining_seconds,
    }))
    return {
      items,
      total: total.rows[0]!.count,
      nextCursor: offset + items.length < total.rows[0]!.count ? nextCursor(offset + items.length) : null,
    }
  })
}

export async function lireDetailOFAdmin(pool: Pool, input: { acteurId: string; workOrderId: string }) {
  return enTransaction(pool, async client => {
    const scope = await scopeWorkOrder(client, input.workOrderId)
    await controlerDroitScope(client, input.acteurId, 'work-order.read', scope)
    const order = await client.query<{
      id: string
      section_id: string
      state: string
      quantity: string
      unit: string
      due_at: Date | null
      lock_version: number
      urgency_declared: boolean
      urgency_motive: string | null
      urgency_weight: string | null
      urgency_valid_until: Date | null
      gamme_revision: string | null
      gamme_version: number | null
      version_calcul: string | null
      refs: { source: string; number: string; sequence: string | null }[] | null
    }>(
      `SELECT w.id, w.section_id, w.state, w.quantity, w.unit, w.due_at, w.lock_version,
         w.urgency_declared, w.urgency_motive, w.urgency_weight, w.urgency_valid_until,
         s.gamme_revision, s.gamme_version, s.version_calcul,
         (SELECT json_agg(json_build_object('source', e.source, 'number', e.number, 'sequence', e.sequence) ORDER BY e.observed_at)
          FROM work_order_external_ref e WHERE e.work_order_id = w.id) AS refs
       FROM work_order w LEFT JOIN work_order_snapshot s ON s.work_order_id = w.id WHERE w.id = $1`,
      [input.workOrderId],
    )
    const row = order.rows[0]
    if (!row) throw new ErreurCommandePlanning('NOT_FOUND', 'OF introuvable')
    const operations = await client.query<{
      operation_id: string
      code: string
      position: number
      duration_seconds: number
      state: string
      remaining_seconds: number | null
      lock_version: number
      quantity_conforme: string | null
      reste_a_faire: number | null
      computed_remaining_seconds: number | null
      remaining_origin: string | null
      progress_at: Date | null
      motive: string | null
    }>(
      `SELECT o.operation_id, o.code, o.position, o.duration_seconds,
         os.state, os.remaining_seconds, os.lock_version,
         p.quantity_conforme, p.reste_a_faire, p.computed_remaining_seconds, p.remaining_origin,
         p.at AS progress_at, p.motive
       FROM work_order_operation o
       JOIN work_order_operation_state os ON os.operation_id = o.operation_id
       LEFT JOIN LATERAL (
         SELECT * FROM work_order_progress p WHERE p.operation_id = o.operation_id ORDER BY p.at DESC, p.id DESC LIMIT 1
       ) p ON TRUE
       WHERE o.work_order_id = $1 ORDER BY o.position`,
      [input.workOrderId],
    )
    return {
      workOrderId: row.id,
      sectionId: row.section_id,
      state: row.state,
      quantity: Number(row.quantity),
      unit: row.unit,
      dueAt: row.due_at?.toISOString() ?? null,
      lockVersion: row.lock_version,
      urgency: row.urgency_declared ? {
        motive: row.urgency_motive,
        weight: Number(row.urgency_weight),
        validUntil: row.urgency_valid_until?.toISOString() ?? null,
      } : null,
      references: row.refs ?? [],
      snapshot: row.gamme_revision ? {
        gammeRevision: row.gamme_revision,
        gammeVersion: row.gamme_version,
        versionCalcul: row.version_calcul,
      } : null,
      operations: operations.rows.map(operation => ({
        operationId: operation.operation_id,
        code: operation.code,
        position: operation.position,
        durationSeconds: operation.duration_seconds,
        state: operation.state,
        remainingSeconds: operation.remaining_seconds ?? operation.computed_remaining_seconds ?? operation.duration_seconds,
        lockVersion: operation.lock_version,
        lastProgress: operation.progress_at ? {
          quantityConforme: Number(operation.quantity_conforme),
          validatedRemainingSeconds: operation.reste_a_faire,
          computedRemainingSeconds: operation.computed_remaining_seconds,
          origin: operation.remaining_origin,
          at: operation.progress_at.toISOString(),
          motive: operation.motive,
        } : null,
      })),
    }
  })
}
