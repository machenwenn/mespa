import {
  ZONES_INITIALES,
  type ContextePlanification,
  type PlanOperation,
  type PlanSegment,
  type PlanSlot,
  type PlageEffectif,
} from '@mespa/domain'
import {
  lireCalendriers,
  lirePools,
  lireProjectionOperations,
  lireResources,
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

export async function construireContexteSection(
  client: PoolClient,
  sectionId: string,
  origineUtcMs: number,
  horizonSeconds: number,
  options: { includeCompleted?: boolean } = {},
): Promise<ContexteSection | null> {
  const section = await client.query<{ id: string; code: string; site_id: string; timezone: string }>(
    `SELECT sec.id, sec.code, sec.site_id, s.timezone FROM section sec
     JOIN site s ON s.id = sec.site_id WHERE sec.id = $1`,
    [sectionId],
  )
  const ligne = section.rows[0]
  if (!ligne) return null

  const resources = await lireResources(client, sectionId)
  const { calendars, windows } = await lireCalendriers(client, ligne, resources, origineUtcMs, horizonSeconds)
  const pools = await lirePools(client, ligne, calendars, origineUtcMs, horizonSeconds)
  const projection = await lireProjectionOperations(client, sectionId, options)
  const segmentsActifs = await lireSegmentsActifs(client, sectionId, origineUtcMs)
  const verrous = await lireVerrousActifs(client, sectionId, origineUtcMs)
  const slots: PlanSlot[] = resources.map(resource => ({
    id: resource.slot_id,
    windows: (windows.get(resource.slot_id) ?? []).map(window => ({
      start: (window.startUtcMs - origineUtcMs) / 1000,
      end: (window.endUtcMs - origineUtcMs) / 1000,
    })),
  }))

  const operations: PlanOperation[] = projection.operations.map(operation => {
    const predecessors = operation.predecessors.map(predecessor => ({
      id: predecessor.id,
      minDelaySeconds: predecessor.delaySeconds,
      completedEndSeconds: predecessor.completedAt ? (predecessor.completedAt.getTime() - origineUtcMs) / 1000 : undefined,
    }))
    const bornesTerminees = predecessors
      .filter(predecessor => predecessor.completedEndSeconds !== undefined)
      .map(predecessor => predecessor.completedEndSeconds! + predecessor.minDelaySeconds)
    const segmentsOperation = segmentsActifs.filter(segment => segment.operationId === operation.operationId)
    const segmentInitial = segmentsOperation[0]
    const phaseDurations = segmentsOperation.length > 0 && segmentsOperation.every(segment => segment.phases)
      ? segmentsOperation.reduce<{ setup: number; startup: number; run: number; unallocated: number }>((total, segment) => ({
          setup: total.setup + segment.phases!.setup,
          startup: total.startup + segment.phases!.startup,
          run: total.run + segment.phases!.run,
          unallocated: total.unallocated + segment.phases!.unallocated,
        }), { setup: 0, startup: 0, run: 0, unallocated: 0 })
      : { setup: operation.setupSeconds, startup: operation.startupSeconds, run: operation.runSeconds, unallocated: 0 }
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
      phaseDurations,
      workforce: operation.workforcePhases.map(besoin => ({ poolId: besoin.poolId, count: besoin.run })),
      workforcePhases: operation.workforcePhases,
      pauseRule: operation.pauseRule,
      started: operation.operationState !== 'PENDING' || operation.startedAt !== null,
      startedSegment: segmentInitial ? { slotId: segmentInitial.slotId, start: segmentInitial.start, end: segmentInitial.end, phases: segmentInitial.phases } : undefined,
      locked: verrou ? { slotId: verrou.slotId, start: verrou.startSeconds, end: verrou.endSeconds } : undefined,
      dueSeconds: operation.dueAt ? (operation.dueAt.getTime() - origineUtcMs) / 1000 : undefined,
      createdSeconds: (operation.createdAt.getTime() - origineUtcMs) / 1000,
    }
  })

  const workforcePools: PlageEffectif[] = pools.flatMap(pool => pool.windows.map(window => ({
    poolId: pool.id,
    start: (Date.parse(window.from) - origineUtcMs) / 1000,
    end: (Date.parse(window.to) - origineUtcMs) / 1000,
    headcount: window.headcount,
  })))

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
