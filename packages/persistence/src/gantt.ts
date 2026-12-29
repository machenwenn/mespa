import {
  buildWorkforceCurve,
  computeSlotLoads,
  ZONES_INITIALES,
  type GanttSegment,
  type GanttWindow,
  type GanttWorkforceWindow,
  type PhaseSeconds,
} from '@mespa/domain'
import { fingerprint } from '@mespa/contracts'
import type { Pool, PoolClient } from 'pg'

import { controlerDroitScope, permissionsEffectivesScope } from './autorisations.js'
import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'
import { lireProjectionOperations, type OperationSectionLue } from './of.js'
import {
  lireCalendriers,
  lirePools,
  lireResources,
  type ResourceRow,
  type SectionRow,
} from './photographie.js'

interface SegmentRow {
  operation_id: string
  slot_id: string
  start_at: Date
  end_at: Date
  phases: PhaseSeconds | null
}

interface PlanCursor {
  version: number
  sourceRevision: string
  startAt: string
  operationId: string
  slotId: string
}

export interface GanttProjectionInput {
  sectionId: string
  actorId: string
  from?: string
  to?: string
  cursor?: string
  limit?: number
  includeCompleted?: boolean
  operationId?: string
  search?: string
  unplacedCursor?: string
  unplacedLimit?: number
  referenceDate?: Date
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

function decode<T>(value: string | undefined, label: string): T | null {
  if (!value) return null
  try {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as T
  } catch {
    throw new ErreurCommandePlanning('INVALID_CONTENT', `${label} invalide`)
  }
}

function segmentDto(row: SegmentRow, orderId: string | null) {
  return {
    operationId: row.operation_id,
    orderId,
    slotId: row.slot_id,
    startAt: row.start_at.toISOString(),
    endAt: row.end_at.toISOString(),
    phases: row.phases ?? undefined,
  }
}

function segmentDomain(row: SegmentRow): GanttSegment {
  return {
    operationId: row.operation_id,
    slotId: row.slot_id,
    startAt: row.start_at.toISOString(),
    endAt: row.end_at.toISOString(),
    phases: row.phases ?? undefined,
  }
}

function windowDto(window: { startUtcMs: number; endUtcMs: number }): GanttWindow {
  return {
    startAt: new Date(window.startUtcMs).toISOString(),
    endAt: new Date(window.endUtcMs).toISOString(),
  }
}

function operationBasic(operation: OperationSectionLue, placed: boolean, fromMs: number) {
  const completedBounds = operation.predecessors
    .filter(predecessor => predecessor.completedAt !== null)
    .map(predecessor => (predecessor.completedAt!.getTime() + predecessor.delaySeconds * 1000 - fromMs) / 1000)
  return {
    operationId: operation.operationId,
    orderId: operation.orderId,
    code: operation.code,
    position: operation.position,
    orderState: operation.orderState,
    operationState: operation.operationState,
    durationSeconds: operation.durationSeconds,
    remainingSeconds: operation.remainingSeconds,
    placed,
    interruptible: operation.interruptible,
    pauseRule: operation.pauseRule,
    slotIds: operation.slotIds,
    predecessors: operation.predecessors.map(predecessor => ({
      operationId: predecessor.id,
      delaySeconds: predecessor.delaySeconds,
      completedAt: predecessor.completedAt?.toISOString() ?? null,
    })),
    earliestStartSeconds: completedBounds.length > 0 ? Math.max(...completedBounds) : undefined,
  }
}

async function readSection(client: PoolClient, sectionId: string) {
  const result = await client.query<SectionRow & { name: string; frozen_until_seconds: number | null; limited_until_seconds: number | null }>(
    `SELECT sec.id, sec.code, sec.name, sec.site_id, s.timezone,
       profile.frozen_until_seconds, profile.limited_until_seconds
     FROM section sec
     JOIN site s ON s.id = sec.site_id
     LEFT JOIN LATERAL (
       SELECT sp.frozen_until_seconds, sp.limited_until_seconds
       FROM scheduling_profile sp
       WHERE sp.section_id = sec.id
       ORDER BY sp.created_at DESC, sp.id DESC LIMIT 1
     ) profile ON TRUE
     WHERE sec.id = $1`,
    [sectionId],
  )
  const section = result.rows[0]
  if (!section) throw new ErreurCommandePlanning('NOT_FOUND', `section ${sectionId} introuvable`)
  return section
}

async function readCurrentVersion(client: PoolClient, sectionId: string) {
  const result = await client.query<{ id: string; version: number }>(
    'SELECT id, version FROM plan_version WHERE section_id = $1 ORDER BY version DESC LIMIT 1',
    [sectionId],
  )
  return result.rows[0] ?? null
}

async function readSegmentPage(
  client: PoolClient,
  input: {
    sectionId: string
    versionId: string
    version: number
    sourceRevision: string
    fromMs: number
    toMs: number
    operationId?: string
    cursor?: string
    limit: number
  },
) {
  const cursor = decode<PlanCursor>(input.cursor, 'curseur de segments')
  if (cursor && cursor.version !== input.version) {
    throw new ErreurCommandePlanning('VERSION_STALE', 'le curseur appartient à une autre version du plan')
  }
  if (cursor && cursor.sourceRevision !== input.sourceRevision) {
    throw new ErreurCommandePlanning('REVISION_STALE', 'les référentiels ont changé pendant la pagination', [], { recoveryAction: 'retry' })
  }
  const params: (string | number | Date)[] = [input.sectionId, input.versionId]
  const conditions = ['section_id = $1', 'version_id = $2']
  if (input.operationId) {
    params.push(input.operationId)
    conditions.push(`operation_id = $${params.length}`)
  } else {
    params.push(new Date(input.toMs), new Date(input.fromMs))
    conditions.push(`start_at < $${params.length - 1}`, `end_at > $${params.length}`)
  }
  if (cursor) {
    if (!cursor.sourceRevision || !cursor.startAt || !cursor.operationId || !cursor.slotId || !Number.isFinite(Date.parse(cursor.startAt))) {
      throw new ErreurCommandePlanning('INVALID_CONTENT', 'curseur de segments invalide')
    }
    params.push(new Date(cursor.startAt), cursor.operationId, cursor.slotId)
    conditions.push(`(start_at, operation_id, slot_id) > ($${params.length - 2}, $${params.length - 1}, $${params.length})`)
  }
  params.push(input.limit + 1)
  const result = await client.query<SegmentRow>(
    `SELECT operation_id, slot_id, start_at, end_at, phases
     FROM plan_segment_active
     WHERE ${conditions.join(' AND ')}
     ORDER BY start_at, operation_id, slot_id
     LIMIT $${params.length}`,
    params,
  )
  const hasMore = result.rows.length > input.limit
  const rows = result.rows.slice(0, input.limit)
  const last = rows.at(-1)
  return {
    rows,
    nextCursor: hasMore && last ? encode({
      version: input.version,
      sourceRevision: input.sourceRevision,
      startAt: last.start_at.toISOString(),
      operationId: last.operation_id,
      slotId: last.slot_id,
    } satisfies PlanCursor) : undefined,
  }
}

async function readOrderReferences(client: PoolClient, orderIds: string[]) {
  if (orderIds.length === 0) return new Map<string, string>()
  const result = await client.query<{ work_order_id: string; number: string }>(
    `SELECT DISTINCT ON (work_order_id) work_order_id, number
     FROM work_order_external_ref
     WHERE work_order_id = ANY($1::uuid[])
     ORDER BY work_order_id, observed_at, id`,
    [orderIds],
  )
  return new Map(result.rows.map(row => [row.work_order_id, row.number]))
}

export async function readGanttProjection(pool: Pool, input: GanttProjectionInput) {
  return enTransaction(pool, async client => {
    const scope = { kind: 'section' as const, refId: input.sectionId }
    await controlerDroitScope(client, input.actorId, 'planning.read', scope)
    const permissions = await permissionsEffectivesScope(client, input.actorId, scope)
    const section = await readSection(client, input.sectionId)
    const referenceMs = (input.referenceDate ?? new Date()).getTime()
    const fromMs = input.from ? Date.parse(input.from) : referenceMs - 3_600_000
    const toMs = input.to ? Date.parse(input.to) : fromMs + 7 * 86_400_000
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs || toMs - fromMs > 90 * 86_400_000) {
      throw new ErreurCommandePlanning('INVALID_CONTENT', 'fenêtre de projection invalide ou supérieure à 90 jours')
    }
    const limit = Math.min(Math.max(input.limit ?? 200, 1), 1000)
    const unplacedLimit = Math.min(Math.max(input.unplacedLimit ?? 50, 1), 100)
    const current = await readCurrentVersion(client, input.sectionId)
    const version = current?.version ?? 0
    const resources = await lireResources(client, input.sectionId)
    const { calendars, windows } = await lireCalendriers(
      client,
      section,
      resources,
      fromMs,
      Math.ceil((toMs - fromMs) / 1000),
    )
    const pools = await lirePools(client, section, calendars, fromMs, Math.ceil((toMs - fromMs) / 1000))
    const projection = await lireProjectionOperations(client, input.sectionId, { includeCompleted: input.includeCompleted })
    const operationsById = new Map(projection.operations.map(operation => [operation.operationId, operation]))
    const orderReferences = await readOrderReferences(client, projection.operations.map(operation => operation.orderId))
    const countsResult = await client.query<{ operation_id: string; count: number }>(
      `SELECT operation_id, count(*)::int AS count
       FROM plan_segment_active WHERE section_id = $1 GROUP BY operation_id`,
      [input.sectionId],
    )
    const segmentCounts = new Map(countsResult.rows.map(row => [row.operation_id, row.count]))
    const lockRevision = await client.query<{
      id: string
      operation_id: string
      slot_id: string | null
      start_at: Date
      end_at: Date
      author_id: string
      motive: string
      plan_version_id: string
      created_at: Date
    }>(
      `SELECT id, operation_id, slot_id, start_at, end_at, author_id, motive, plan_version_id, created_at
       FROM manual_lock WHERE section_id = $1 AND removed_at IS NULL ORDER BY id`,
      [input.sectionId],
    )
    const sourceRevision = fingerprint({
      section,
      current,
      resources,
      calendars,
      pools,
      operations: projection.operations.map(operation => ({
        ...operation,
        startedAt: operation.startedAt?.toISOString() ?? null,
        completedAt: operation.completedAt?.toISOString() ?? null,
        createdAt: operation.createdAt.toISOString(),
        dueAt: operation.dueAt?.toISOString() ?? null,
        predecessors: operation.predecessors.map(predecessor => ({
          ...predecessor,
          completedAt: predecessor.completedAt?.toISOString() ?? null,
        })),
      })),
      diagnostics: projection.diagnostics,
      orderReferences: [...orderReferences.entries()].sort(([left], [right]) => left.localeCompare(right)),
      locks: lockRevision.rows.map(lock => ({
        ...lock,
        start_at: lock.start_at.toISOString(),
        end_at: lock.end_at.toISOString(),
        created_at: lock.created_at.toISOString(),
      })),
    })
    const activeWindowResult = current ? await client.query<SegmentRow>(
      `SELECT operation_id, slot_id, start_at, end_at, phases
       FROM plan_segment_active
       WHERE section_id = $1 AND version_id = $2 AND start_at < $3 AND end_at > $4
       ORDER BY start_at, operation_id, slot_id`,
      [input.sectionId, current.id, new Date(toMs), new Date(fromMs)],
    ) : { rows: [] as SegmentRow[] }
    const activeWindow = activeWindowResult.rows
    const page = current ? await readSegmentPage(client, {
      sectionId: input.sectionId,
      versionId: current.id,
      version,
      sourceRevision,
      fromMs,
      toMs,
      operationId: input.operationId,
      cursor: input.cursor,
      limit,
    }) : { rows: [] as SegmentRow[], nextCursor: undefined }
    const search = input.search?.trim().toLocaleLowerCase('fr') ?? ''
    const unplaced = projection.operations.filter(operation => {
      if ((segmentCounts.get(operation.operationId) ?? 0) > 0 || operation.remainingSeconds <= 0) return false
      if (!search) return true
      return operation.code.toLocaleLowerCase('fr').includes(search)
        || operation.orderId.toLocaleLowerCase('fr').includes(search)
        || (orderReferences.get(operation.orderId) ?? '').toLocaleLowerCase('fr').includes(search)
    })
    const unplacedOffsetCursor = decode<{ offset: number; search: string; version: number; sourceRevision: string }>(input.unplacedCursor, 'curseur des opérations non placées')
    if (unplacedOffsetCursor && (unplacedOffsetCursor.search !== search || unplacedOffsetCursor.version !== version || unplacedOffsetCursor.sourceRevision !== sourceRevision || !Number.isSafeInteger(unplacedOffsetCursor.offset) || unplacedOffsetCursor.offset < 0)) {
      throw new ErreurCommandePlanning('INVALID_CONTENT', 'curseur des opérations non placées invalide')
    }
    const unplacedOffset = unplacedOffsetCursor?.offset ?? 0
    const unplacedPage = unplaced.slice(unplacedOffset, unplacedOffset + unplacedLimit)
    const unplacedNextOffset = unplacedOffset + unplacedPage.length
    const relevantIds = new Set([
      ...page.rows.map(row => row.operation_id),
      ...unplacedPage.map(operation => operation.operationId),
      ...(input.operationId ? [input.operationId] : []),
    ])
    const relevantOperations = projection.operations.filter(operation => relevantIds.has(operation.operationId))
    const relevantOrderIds = [...new Set(relevantOperations.map(operation => operation.orderId))]
    const orderDetailsResult = relevantOrderIds.length === 0 ? { rows: [] as {
      id: string
      quantity: string
      unit: string
      due_at: Date | null
      urgency_declared: boolean
    }[] } : await client.query<{
      id: string
      quantity: string
      unit: string
      due_at: Date | null
      urgency_declared: boolean
    }>(
      `SELECT id, quantity, unit, due_at, urgency_declared
       FROM work_order WHERE id = ANY($1::uuid[])`,
      [relevantOrderIds],
    )
    const orderDetails = new Map(orderDetailsResult.rows.map(row => [row.id, row]))
    const relevantOperationIds = [...relevantIds]
    const progressResult = relevantOperationIds.length === 0 ? { rows: [] as {
      operation_id: string
      quantity_conforme: string
      reste_a_faire: number | null
      motive: string
      at: Date
    }[] } : await client.query<{
      operation_id: string
      quantity_conforme: string
      reste_a_faire: number | null
      motive: string
      at: Date
    }>(
      `SELECT DISTINCT ON (operation_id) operation_id, quantity_conforme, reste_a_faire, motive, at
       FROM work_order_progress
       WHERE operation_id = ANY($1::uuid[])
       ORDER BY operation_id, at DESC, id DESC`,
      [relevantOperationIds],
    )
    const progressByOperation = new Map(progressResult.rows.map(row => [row.operation_id, row]))
    const diagnosticsByOperation = new Map<string, { code: string; detail: string }[]>()
    for (const diagnostic of projection.diagnostics) {
      if (!diagnostic.operationId) continue
      const reasons = diagnosticsByOperation.get(diagnostic.operationId) ?? []
      reasons.push({ code: diagnostic.code, detail: diagnostic.detail })
      diagnosticsByOperation.set(diagnostic.operationId, reasons)
    }
    const operationDetails = relevantOperations.map(operation => {
      const order = orderDetails.get(operation.orderId)
      if (!order) throw new ErreurCommandePlanning('CONFLICT', `OF ${operation.orderId} absent pour l’opération ${operation.operationId}`)
      const progress = progressByOperation.get(operation.operationId)
      const waitingReasons = diagnosticsByOperation.get(operation.operationId) ?? []
      if ((segmentCounts.get(operation.operationId) ?? 0) === 0 && waitingReasons.length === 0) {
        waitingReasons.push({ code: 'NOT_PLACED', detail: 'opération complète sans segment engagé' })
      }
      return {
        operationId: operation.operationId,
        orderId: operation.orderId,
        orderReference: orderReferences.get(operation.orderId) ?? null,
        quantity: Number(order.quantity),
        unit: order.unit,
        dueAt: order?.due_at?.toISOString() ?? operation.dueAt?.toISOString() ?? null,
        startedAt: operation.startedAt?.toISOString() ?? null,
        completedAt: operation.completedAt?.toISOString() ?? null,
        urgency: order?.urgency_declared ?? false,
        segmentCount: segmentCounts.get(operation.operationId) ?? 0,
        waitingReasons,
        progress: progress ? {
          quantityConforme: Number(progress.quantity_conforme),
          remainingSeconds: progress.reste_a_faire,
          motive: progress.motive,
          at: progress.at.toISOString(),
        } : null,
      }
    })
    const dependencyResult = relevantOperationIds.length === 0 ? { rows: [] as {
      operation_id: string
      predecessor_operation_id: string
      predecessor_section_id: string
      delay_seconds: number
      max_delay_seconds: number | null
    }[] } : await client.query<{
      operation_id: string
      predecessor_operation_id: string
      predecessor_section_id: string
      delay_seconds: number
      max_delay_seconds: number | null
    }>(
      `SELECT link.operation_id, link.predecessor_operation_id,
         predecessor.section_id AS predecessor_section_id,
         link.delay_seconds, link.max_delay_seconds
       FROM work_order_operation_predecessor link
       JOIN operation_identity predecessor ON predecessor.id = link.predecessor_operation_id
       WHERE link.operation_id = ANY($1::uuid[])
       ORDER BY link.operation_id, link.predecessor_operation_id`,
      [relevantOperationIds],
    )
    const resourceStateResult = await client.query<{ slot_id: string; resource_kind: string; resource_disabled: Date | null; slot_disabled: Date | null }>(
      `SELECT sl.id AS slot_id, r.kind AS resource_kind, r.disabled_at AS resource_disabled, sl.disabled_at AS slot_disabled
       FROM resource_slot sl JOIN resource r ON r.id = sl.resource_id
       WHERE r.section_id = $1`,
      [input.sectionId],
    )
    const resourceStates = new Map(resourceStateResult.rows.map(row => [row.slot_id, row]))
    const resourceDtos = resources.map((resource: ResourceRow) => {
      const assignments = calendars.flatMap(calendar => calendar.assignments.filter(assignment => assignment.resourceId === resource.id).map(assignment => ({ calendar, assignment })))
      const exceptions = assignments.flatMap(({ calendar }) => calendar.exceptions.map(exception => ({
        id: exception.id,
        slotId: resource.slot_id,
        kind: exception.kind,
        startAt: exception.startAt,
        endAt: exception.endAt,
        label: exception.label,
      })))
      const state = resourceStates.get(resource.slot_id)
      if (!state) throw new ErreurCommandePlanning('CONFLICT', `slot ${resource.slot_id} absent du référentiel`)
      return {
        slotId: resource.slot_id,
        resourceId: resource.id,
        resourceCode: resource.code,
        resourceKind: state.resource_kind,
        label: resource.slot_label,
        disabled: Boolean(state?.resource_disabled || state?.slot_disabled),
        calendarKnown: assignments.length > 0,
        windows: (windows.get(resource.slot_id) ?? []).map(windowDto),
        exceptions,
      }
    })
    const windowsBySlot = new Map(resourceDtos.map(resource => [
      resource.slotId,
      resource.calendarKnown ? resource.windows : null,
    ]))
    const slotLoads = computeSlotLoads({
      segments: activeWindow.map(segmentDomain),
      windowsBySlot,
      fromMs,
      toMs,
    })
    const workforceWindows: GanttWorkforceWindow[] = pools.flatMap(pool => pool.windows.map(window => ({
      poolId: pool.id,
      startAt: window.from,
      endAt: window.to,
      headcount: window.headcount,
    })))
    const workforceCurve = buildWorkforceCurve({
      operations: projection.operations.map(operation => ({ operationId: operation.operationId, workforcePhases: operation.workforcePhases })),
      segments: activeWindow.map(segmentDomain),
      pools: workforceWindows,
      fromMs,
      toMs,
    }).map(interval => ({
      poolId: interval.poolId,
      poolCode: pools.find(pool => pool.id === interval.poolId)?.code ?? interval.poolId,
      startAt: new Date(interval.startMs).toISOString(),
      endAt: new Date(interval.endMs).toISOString(),
      demand: interval.demand,
      available: interval.available,
      status: interval.status,
    }))
    const locksResult = await client.query<{
      id: string
      operation_id: string
      slot_id: string | null
      start_at: Date
      end_at: Date
      author_id: string
      author_name: string
      motive: string
      version: number
      created_at: Date
    }>(
      `SELECT lock.id, lock.operation_id, lock.slot_id, lock.start_at, lock.end_at,
         lock.author_id, u.display_name AS author_name, lock.motive,
         v.version, lock.created_at
       FROM manual_lock lock
       JOIN mespa_user u ON u.id = lock.author_id
       JOIN plan_version v ON v.id = lock.plan_version_id
       WHERE lock.section_id = $1 AND lock.removed_at IS NULL
       ORDER BY lock.created_at, lock.id`,
      [input.sectionId],
    )
    const pageSegments = page.rows.map(row => segmentDto(
      row,
      operationsById.get(row.operation_id)?.orderId ?? projection.operationOrderIds[row.operation_id] ?? null,
    ))
    const operations = relevantOperations.map(operation => operationBasic(operation, (segmentCounts.get(operation.operationId) ?? 0) > 0, fromMs))
    const unplacedDto = unplacedPage.map(operation => ({
      operationId: operation.operationId,
      orderId: operation.orderId,
      reasons: diagnosticsByOperation.get(operation.operationId) ?? [{ code: 'NOT_PLACED', detail: 'opération complète sans segment engagé' }],
    }))
    const warnings: string[] = []
    if (resourceDtos.length > 500) warnings.push('Ressources limitées à 500 : réduire le périmètre de la section.')
    if (workforceCurve.length > 2000) warnings.push('Courbe des effectifs limitée aux 2 000 premiers intervalles : réduire la fenêtre.')
    if (locksResult.rows.length > 1000) warnings.push('Verrous limités aux 1 000 plus anciens : réduire le périmètre.')
    if (dependencyResult.rows.length > 5000) warnings.push('Dépendances limitées aux 5 000 premières : réduire le périmètre.')
    const relevantOrderIdsForDiagnostics = new Set(relevantOperations.map(operation => operation.orderId))
    const diagnostics = projection.diagnostics.filter(diagnostic =>
      diagnostic.operationId ? relevantIds.has(diagnostic.operationId) : relevantOrderIdsForDiagnostics.has(diagnostic.orderId),
    )
    return {
      schemaVersion: 1 as const,
      sectionId: input.sectionId,
      version,
      etag: `"plan-${version}"`,
      generatedAt: new Date(referenceMs).toISOString(),
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
      referenceAt: new Date(referenceMs).toISOString(),
      section: {
        sectionId: section.id,
        siteId: section.site_id,
        code: section.code,
        name: section.name,
        timezone: section.timezone,
      },
      segments: pageSegments,
      operations,
      unplaced: unplacedDto,
      diagnostics,
      totalRemainingSeconds: projection.operations.reduce((total, operation) => total + operation.remainingSeconds, 0),
      nextCursor: page.nextCursor,
      resources: resourceDtos.slice(0, 500),
      locks: locksResult.rows.slice(0, 1000).map(row => ({
        lockId: row.id,
        operationId: row.operation_id,
        slotId: row.slot_id,
        startAt: row.start_at.toISOString(),
        endAt: row.end_at.toISOString(),
        authorId: row.author_id,
        authorName: row.author_name,
        motive: row.motive,
        planVersion: row.version,
        createdAt: row.created_at.toISOString(),
      })),
      zones: {
        referenceAt: new Date(referenceMs).toISOString(),
        frozenUntilSeconds: section.frozen_until_seconds ?? ZONES_INITIALES.frozenUntilSeconds,
        limitedUntilSeconds: section.limited_until_seconds ?? ZONES_INITIALES.limitedUntilSeconds,
      },
      slotLoads: slotLoads.slice(0, 500),
      workforceCurve: workforceCurve.slice(0, 2000),
      dependencies: dependencyResult.rows.slice(0, 5000).map(row => ({
        operationId: row.operation_id,
        predecessorOperationId: row.predecessor_operation_id,
        predecessorSectionId: row.predecessor_section_id,
        external: row.predecessor_section_id !== input.sectionId,
        delaySeconds: row.delay_seconds,
        maxDelaySeconds: row.max_delay_seconds ?? undefined,
      })),
      operationDetails,
      permissions,
      unplacedTotal: unplaced.length,
      unplacedNextCursor: unplacedNextOffset < unplaced.length ? encode({ offset: unplacedNextOffset, search, version, sourceRevision }) : undefined,
      operationComplete: input.operationId ? !page.nextCursor : undefined,
      warnings,
      sourceRevision,
    }
  }, { isolationLevel: 'REPEATABLE READ' })
}

export async function readOperationSection(pool: Pool, operationId: string): Promise<string> {
  return enTransaction(pool, async client => {
    const result = await client.query<{ section_id: string }>(
      `SELECT section_id FROM operation_identity WHERE id = $1
       UNION
       SELECT section_id FROM plan_segment_active WHERE operation_id = $1
       LIMIT 1`,
      [operationId],
    )
    const sectionId = result.rows[0]?.section_id
    if (!sectionId) throw new ErreurCommandePlanning('NOT_FOUND', `opération ${operationId} introuvable`)
    return sectionId
  })
}

export async function readEventsAfter(
  client: PoolClient,
  sectionId: string,
  afterId: number,
  limit = 100,
) {
  const result = await client.query<{ id: string; event_type: string; schema_version: number; payload: unknown; created_at: Date }>(
    `SELECT id, event_type, schema_version, payload, created_at
     FROM outbox_message
     WHERE section_id = $1 AND id > $2
     ORDER BY id
     LIMIT $3`,
    [sectionId, afterId, Math.min(Math.max(limit, 1), 1000)],
  )
  return result.rows.map(row => ({
    id: Number(row.id),
    eventType: row.event_type,
    schemaVersion: row.schema_version,
    payload: row.payload,
    createdAt: row.created_at,
  }))
}

export async function readLatestEventId(client: PoolClient): Promise<number> {
  const result = await client.query<{ id: string }>('SELECT COALESCE(max(id), 0)::text AS id FROM outbox_message')
  const id = Number(result.rows[0]?.id ?? 0)
  if (!Number.isSafeInteger(id)) throw new ErreurCommandePlanning('CONFLICT', 'identifiant de flux au-delà de la précision JavaScript')
  return id
}
