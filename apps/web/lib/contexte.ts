import {
  fenetresOuvertes,
  fusionner,
  ZONES_INITIALES,
  type CalendarException,
  type ContextePlanification,
  type Cycle,
  type PlanOperation,
  type PlanSegment,
  type PlanSlot,
  type PlageEffectif,
} from '@mespa/domain'
import {
  lireProjectionOperations,
  lireSegmentsActifs,
  lireVerrousActifs,
  type ProjectionOperationsSection,
} from '@mespa/persistence'
import type { Pool, PoolClient } from 'pg'

export interface ContexteSection {
  contexte: ContextePlanification
  sectionId: string
  siteId: string
  projection: ProjectionOperationsSection
  segmentsActifs: PlanSegment[]
}

interface AssignmentRow {
  slot_id: string
  calendar_id: string
  cycle_id: string
  from_at: Date
  to_at: Date
}

export async function construireContexteSection(
  client: PoolClient,
  sectionId: string,
  origineUtcMs: number,
  horizonSeconds: number,
  options: { includeCompleted?: boolean } = {},
): Promise<ContexteSection | null> {
  const section = await client.query<{ id: string; site_id: string; timezone: string }>(
    `SELECT sec.id, sec.site_id, s.timezone FROM section sec
     JOIN site s ON s.id = sec.site_id WHERE sec.id = $1`,
    [sectionId],
  )
  const ligne = section.rows[0]
  if (!ligne) return null
  const finUtcMs = origineUtcMs + horizonSeconds * 1000

  const slotsResult = await client.query<{ id: string }>(
    `SELECT sl.id FROM resource_slot sl
     JOIN resource r ON r.id = sl.resource_id
     WHERE r.section_id = $1 ORDER BY sl.id`,
    [sectionId],
  )
  const assignmentsResult = await client.query<AssignmentRow>(
    `SELECT sl.id AS slot_id, a.calendar_id, a.cycle_id, a.from_at, a.to_at
     FROM calendar_assignment a
     JOIN resource r ON r.id = a.resource_id
     JOIN resource_slot sl ON sl.resource_id = r.id
     WHERE r.section_id = $1 AND a.from_at < $3 AND a.to_at > $2
     ORDER BY sl.id, a.from_at`,
    [sectionId, new Date(origineUtcMs), new Date(finUtcMs)],
  )
  const shiftsResult = await client.query<{
    cycle_id: string
    shift_id: string
    days_of_week: number[]
    start_local: string
    end_local: string
  }>(
    `SELECT DISTINCT a.cycle_id, sh.id AS shift_id, sh.days_of_week, sh.start_local, sh.end_local
     FROM calendar_assignment a
     JOIN resource r ON r.id = a.resource_id
     JOIN calendar_shift sh ON sh.cycle_id = a.cycle_id
     WHERE r.section_id = $1 AND a.from_at < $3 AND a.to_at > $2`,
    [sectionId, new Date(origineUtcMs), new Date(finUtcMs)],
  )
  const exceptionsResult = await client.query<{
    slot_id: string
    calendar_id: string
    id: string
    kind: 'closure' | 'maintenance'
    start_at: Date
    end_at: Date
  }>(
    `SELECT DISTINCT sl.id AS slot_id, e.calendar_id, e.id, e.kind, e.start_at, e.end_at
     FROM calendar_exception e
     JOIN calendar_assignment a ON a.calendar_id = e.calendar_id
     JOIN resource r ON r.id = a.resource_id
     JOIN resource_slot sl ON sl.resource_id = r.id
     WHERE r.section_id = $1 AND a.from_at < $3 AND a.to_at > $2
       AND e.start_at < $3 AND e.end_at > $2`,
    [sectionId, new Date(origineUtcMs), new Date(finUtcMs)],
  )
  const projection = await lireProjectionOperations(client, sectionId, options)
  const segmentsActifs = await lireSegmentsActifs(client, sectionId, origineUtcMs)
  const verrous = await lireVerrousActifs(client, sectionId, origineUtcMs)

  const cycles = new Map<string, Cycle>()
  for (const shift of shiftsResult.rows) {
    const cycle = cycles.get(shift.cycle_id) ?? { id: shift.cycle_id, shifts: [] }
    if (!cycle.shifts.some(candidate => candidate.startLocal === shift.start_local && candidate.endLocal === shift.end_local &&
      candidate.daysOfWeek.join(',') === shift.days_of_week.join(','))) {
      cycle.shifts.push({
        daysOfWeek: shift.days_of_week,
        startLocal: shift.start_local,
        endLocal: shift.end_local,
      })
    }
    cycles.set(shift.cycle_id, cycle)
  }

  const slots: PlanSlot[] = slotsResult.rows.map(slot => {
    const windows = assignmentsResult.rows.filter(assignment => assignment.slot_id === slot.id).flatMap(assignment => {
      const cycle = cycles.get(assignment.cycle_id)
      if (!cycle) return []
      const exceptions: CalendarException[] = exceptionsResult.rows
        .filter(exception => exception.slot_id === slot.id && exception.calendar_id === assignment.calendar_id)
        .map(exception => ({
          id: exception.id,
          kind: exception.kind,
          startUtcMs: exception.start_at.getTime(),
          endUtcMs: exception.end_at.getTime(),
        }))
      const from = Math.max(origineUtcMs, assignment.from_at.getTime())
      const to = Math.min(finUtcMs, assignment.to_at.getTime())
      return fenetresOuvertes(ligne.timezone, cycle, exceptions, from, to)
    })
    return {
      id: slot.id,
      windows: fusionner(windows).map(window => ({
        start: (window.startUtcMs - origineUtcMs) / 1000,
        end: (window.endUtcMs - origineUtcMs) / 1000,
      })),
    }
  })

  const operations: PlanOperation[] = projection.operations.map(operation => {
    const predecessors = operation.predecessors.map(predecessor => ({
      id: predecessor.id,
      minDelaySeconds: predecessor.delaySeconds,
      completedEndSeconds: predecessor.completedAt ? (predecessor.completedAt.getTime() - origineUtcMs) / 1000 : undefined,
    }))
    const bornesTerminees = predecessors
      .filter(predecessor => predecessor.completedEndSeconds !== undefined)
      .map(predecessor => predecessor.completedEndSeconds! + predecessor.minDelaySeconds)
    const segmentInitial = segmentsActifs.find(segment => segment.operationId === operation.operationId)
    const verrou = verrous.find(candidate => candidate.operationId === operation.operationId)
    return {
      id: operation.operationId,
      orderId: operation.orderId,
      durationSeconds: operation.remainingSeconds,
      interruptible: operation.interruptible,
      predecessorId: predecessors.length === 1 ? predecessors[0]!.id : undefined,
      predecessors,
      earliestStartSeconds: bornesTerminees.length > 0 ? Math.max(...bornesTerminees) : undefined,
      minDelaySeconds: predecessors.length === 1 ? predecessors[0]!.minDelaySeconds : 0,
      slotIds: operation.slotIds,
      setupKey: operation.setupKey,
      setupSeconds: operation.setupSeconds,
      workforce: operation.workforcePhases.map(besoin => ({ poolId: besoin.poolId, count: besoin.run })),
      workforcePhases: operation.workforcePhases,
      pauseRule: operation.pauseRule,
      started: operation.operationState !== 'PENDING' || operation.startedAt !== null,
      startedSegment: segmentInitial ? { slotId: segmentInitial.slotId, start: segmentInitial.start, end: segmentInitial.end } : undefined,
      locked: verrou ? { slotId: verrou.slotId, start: verrou.startSeconds, end: verrou.endSeconds } : undefined,
      dueSeconds: operation.dueAt ? (operation.dueAt.getTime() - origineUtcMs) / 1000 : undefined,
      createdSeconds: (operation.createdAt.getTime() - origineUtcMs) / 1000,
    }
  })

  const workforceResult = await client.query<{ pool_id: string; start_at: Date; end_at: Date; headcount: number }>(
    `SELECT sw.pool_id, sw.start_at, sw.end_at, sw.headcount
     FROM staffing_window sw
     JOIN workforce_pool wp ON wp.id = sw.pool_id
     WHERE wp.section_id = $1 AND sw.start_at < $3 AND sw.end_at > $2
     ORDER BY sw.start_at`,
    [sectionId, new Date(origineUtcMs), new Date(finUtcMs)],
  )
  const workforcePools: PlageEffectif[] = workforceResult.rows.map(row => ({
    poolId: row.pool_id,
    start: (row.start_at.getTime() - origineUtcMs) / 1000,
    end: (row.end_at.getTime() - origineUtcMs) / 1000,
    headcount: row.headcount,
  }))

  return {
    sectionId,
    siteId: ligne.site_id,
    projection,
    segmentsActifs,
    contexte: {
      origineUtcMs,
      horizonSeconds,
      operations,
      slots,
      workforcePools,
      zones: ZONES_INITIALES,
      nowSeconds: 0,
    },
  }
}

export async function construireContexteAvecPool(
  pool: Pool,
  sectionId: string,
  origineUtcMs: number,
  horizonSeconds: number,
  options: { includeCompleted?: boolean } = {},
): Promise<ContexteSection | null> {
  const client = await pool.connect()
  try {
    return await construireContexteSection(client, sectionId, origineUtcMs, horizonSeconds, options)
  } finally {
    client.release()
  }
}
