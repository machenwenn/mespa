import type { BesoinHumainPhase, PhaseSeconds } from './plan.js'

export interface GanttSegment {
  operationId: string
  slotId: string
  startAt: string
  endAt: string
  phases?: PhaseSeconds
}

export interface GanttOperationWorkforce {
  operationId: string
  workforcePhases: BesoinHumainPhase[]
}

export interface GanttWindow {
  startAt: string
  endAt: string
}

export interface GanttWorkforceWindow extends GanttWindow {
  poolId: string
  headcount: number
}

export type KeyboardAction =
  | { type: 'move'; deltaSeconds: number }
  | { type: 'apply' }
  | { type: 'cancel' }
  | { type: 'none' }

export function proposeTranslation<T extends GanttSegment>(
  segments: T[],
  operationId: string,
  newStartAt: string,
): { deltaSeconds: number; segments: T[] } | null {
  const owned = segments.filter(segment => segment.operationId === operationId)
  const newStartMs = Date.parse(newStartAt)
  if (owned.length === 0 || !Number.isFinite(newStartMs)) return null
  const firstStartMs = Math.min(...owned.map(segment => Date.parse(segment.startAt)))
  const deltaMs = newStartMs - firstStartMs
  if (deltaMs === 0 || deltaMs % 1000 !== 0) return null
  const deltaSeconds = deltaMs / 1000
  return {
    deltaSeconds,
    segments: segments.map(segment => segment.operationId === operationId
      ? {
          ...segment,
          startAt: new Date(Date.parse(segment.startAt) + deltaMs).toISOString(),
          endAt: new Date(Date.parse(segment.endAt) + deltaMs).toISOString(),
        }
      : segment),
  }
}

export function keyboardAction(
  key: { key: string; shiftKey?: boolean },
  quantumSeconds = 3600,
): KeyboardAction {
  const multiplier = key.shiftKey === true ? 24 : 1
  if (key.key === 'ArrowLeft') return { type: 'move', deltaSeconds: -quantumSeconds * multiplier }
  if (key.key === 'ArrowRight') return { type: 'move', deltaSeconds: quantumSeconds * multiplier }
  if (key.key === 'Enter') return { type: 'apply' }
  if (key.key === 'Escape') return { type: 'cancel' }
  return { type: 'none' }
}

export function verticalSlice(input: {
  scrollTop: number
  viewportHeight: number
  rowHeight: number
  rowCount: number
  overscan?: number
}): { startIndex: number; endIndex: number; totalHeight: number } {
  const overscan = input.overscan ?? 4
  const first = Math.max(0, Math.floor(input.scrollTop / input.rowHeight))
  const last = Math.floor((input.scrollTop + input.viewportHeight) / input.rowHeight)
  return {
    startIndex: Math.max(0, first - overscan),
    endIndex: Math.min(input.rowCount, last + 1 + overscan),
    totalHeight: input.rowCount * input.rowHeight,
  }
}

export function horizontalSlice(input: {
  scrollLeft: number
  viewportWidth: number
  fromMs: number
  toMs: number
  pixelsPerMs: number
  overscanPx?: number
}): { fromMs: number; toMs: number } {
  const overscanMs = (input.overscanPx ?? 80) / input.pixelsPerMs
  return {
    fromMs: Math.max(input.fromMs, input.fromMs + input.scrollLeft / input.pixelsPerMs - overscanMs),
    toMs: Math.min(input.toMs, input.fromMs + (input.scrollLeft + input.viewportWidth) / input.pixelsPerMs + overscanMs),
  }
}

export function visibleSegments<T extends GanttSegment>(
  segments: T[],
  slotIds: ReadonlySet<string>,
  fromMs: number,
  toMs: number,
): T[] {
  return segments.filter(segment => {
    if (!slotIds.has(segment.slotId)) return false
    const startMs = Date.parse(segment.startAt)
    const endMs = Date.parse(segment.endAt)
    return endMs > fromMs && startMs < toMs
  })
}

export function computeSlotLoads(input: {
  segments: GanttSegment[]
  windowsBySlot: ReadonlyMap<string, GanttWindow[] | null>
  fromMs: number
  toMs: number
}): {
  slotId: string
  loadSeconds: number
  availableSeconds: number | null
  capacityState: 'available' | 'zero' | 'unknown'
  utilizationRatio: number | null
}[] {
  const overlap = (startAt: string, endAt: string) => Math.max(
    0,
    Math.min(input.toMs, Date.parse(endAt)) - Math.max(input.fromMs, Date.parse(startAt)),
  )
  return [...input.windowsBySlot.entries()].map(([slotId, windows]) => {
    const loadMs = input.segments
      .filter(segment => segment.slotId === slotId)
      .reduce((total, segment) => total + overlap(segment.startAt, segment.endAt), 0)
    const availableMs = windows === null
      ? null
      : windows.reduce((total, window) => total + overlap(window.startAt, window.endAt), 0)
    const availableSeconds = availableMs === null ? null : availableMs / 1000
    return {
      slotId,
      loadSeconds: loadMs / 1000,
      availableSeconds,
      capacityState: availableSeconds === null ? 'unknown' : availableSeconds === 0 ? 'zero' : 'available',
      utilizationRatio: availableSeconds !== null && availableSeconds > 0 ? loadMs / 1000 / availableSeconds : null,
    }
  })
}

export interface WorkforceCurveInterval {
  poolId: string
  startMs: number
  endMs: number
  demand: number | null
  available: number | null
  status: 'ok' | 'over' | 'zero' | 'unknown'
}

export function buildWorkforceCurve(input: {
  operations: GanttOperationWorkforce[]
  segments: GanttSegment[]
  pools: GanttWorkforceWindow[]
  fromMs: number
  toMs: number
}): WorkforceCurveInterval[] {
  const operations = new Map(input.operations.map(operation => [operation.operationId, operation]))
  const demands: { poolId: string; startMs: number; endMs: number; count: number | null }[] = []
  const clip = (startMs: number, endMs: number) => ({
    startMs: Math.max(input.fromMs, startMs),
    endMs: Math.min(input.toMs, endMs),
  })
  for (const segment of input.segments) {
    const operation = operations.get(segment.operationId)
    if (!operation) continue
    const segmentStart = Date.parse(segment.startAt)
    const segmentEnd = Date.parse(segment.endAt)
    if (segmentEnd <= input.fromMs || segmentStart >= input.toMs) continue
    if (!segment.phases) {
      for (const need of operation.workforcePhases) {
        if (need.setup + need.startup + need.run === 0) continue
        const interval = clip(segmentStart, segmentEnd)
        if (interval.endMs > interval.startMs) demands.push({ poolId: need.poolId, ...interval, count: null })
      }
      continue
    }
    let cursor = segmentStart
    for (const phase of ['setup', 'startup', 'run'] as const) {
      const durationMs = segment.phases[phase] * 1000
      const startMs = cursor
      const endMs = cursor + durationMs
      cursor = endMs
      if (durationMs === 0) continue
      for (const need of operation.workforcePhases) {
        const count = need[phase]
        if (count === 0) continue
        const interval = clip(startMs, endMs)
        if (interval.endMs > interval.startMs) demands.push({ poolId: need.poolId, ...interval, count })
      }
    }
  }
  const poolIds = new Set([...input.pools.map(pool => pool.poolId), ...demands.map(demand => demand.poolId)])
  const result: WorkforceCurveInterval[] = []
  for (const poolId of poolIds) {
    const poolDemands = demands.filter(demand => demand.poolId === poolId)
    const capacities = input.pools.filter(pool => pool.poolId === poolId)
    const points = new Set<number>([input.fromMs, input.toMs])
    for (const demand of poolDemands) {
      points.add(demand.startMs)
      points.add(demand.endMs)
    }
    for (const capacity of capacities) {
      const interval = clip(Date.parse(capacity.startAt), Date.parse(capacity.endAt))
      if (interval.endMs <= interval.startMs) continue
      points.add(interval.startMs)
      points.add(interval.endMs)
    }
    const ordered = [...points].sort((a, b) => a - b)
    for (let index = 0; index + 1 < ordered.length; index += 1) {
      const startMs = ordered[index]!
      const endMs = ordered[index + 1]!
      if (endMs <= startMs) continue
      const middle = startMs + (endMs - startMs) / 2
      const active = poolDemands.filter(demand => demand.startMs <= middle && middle < demand.endMs)
      const covering = capacities.filter(capacity => Date.parse(capacity.startAt) <= middle && middle < Date.parse(capacity.endAt))
      const unknownDemand = active.some(demand => demand.count === null)
      const demand = unknownDemand ? null : active.reduce((total, item) => total + (item.count ?? 0), 0)
      const available = covering.length === 1 ? covering[0]!.headcount : null
      if ((demand === 0 || demand === null && active.length === 0) && available === null) continue
      result.push({
        poolId,
        startMs,
        endMs,
        demand,
        available,
        status: demand === null || available === null
          ? 'unknown'
          : available === 0
            ? 'zero'
            : demand > available ? 'over' : 'ok',
      })
    }
  }
  return result.sort((a, b) => a.poolId.localeCompare(b.poolId) || a.startMs - b.startMs)
}
