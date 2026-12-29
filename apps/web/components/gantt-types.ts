import type { PlanProjection } from '@mespa/contracts'

export type GanttProjection = PlanProjection
export type GanttSegment = GanttProjection['segments'][number]
export type GanttOperation = GanttProjection['operations'][number]
export type GanttSlot = NonNullable<GanttProjection['resources']>[number]
export type GanttOperationDetail = NonNullable<GanttProjection['operationDetails']>[number]
export type GanttLock = NonNullable<GanttProjection['locks']>[number]
export type GanttZoom = 'hour' | 'day' | 'week'

export interface GanttScroll {
  top: number
  left: number
}

export interface GanttViewportSize {
  width: number
  height: number
}

export interface GanttDragState {
  operationId: string
  version: number
  sourceRevision: string
  originalSegments: GanttSegment[]
  firstStartAt: string
  proposedStartAt: string
  deltaSeconds: number
  pointerId: number | null
  startX: number
  moved: boolean
  idempotencyKey: string
}

export interface GanttConflict {
  operationId: string
  startAt: string
  version: number
  status: number
  code: string
  message: string
}

export interface GanttViewport {
  from: string
  to: string
  zoom: GanttZoom
  scrollLeft: number
  scrollTop: number
}

export function ganttSegmentKey(segment: GanttSegment): string {
  return `${segment.operationId}:${segment.slotId}:${segment.startAt}`
}

export function ganttPixelsPerMs(zoom: GanttZoom): number {
  if (zoom === 'hour') return 0.00004
  if (zoom === 'day') return 0.00001
  return 0.0000025
}
