'use client'

import { horizontalSlice, verticalSlice, visibleSegments } from '@mespa/domain'
import { useMemo, type KeyboardEvent, type PointerEvent, type RefObject, type UIEvent } from 'react'

import {
  ganttPixelsPerMs,
  ganttSegmentKey,
  type GanttProjection,
  type GanttScroll,
  type GanttSegment,
  type GanttViewportSize,
  type GanttZoom,
} from './gantt-types'

const ROW_HEIGHT = 48
const AXIS_HEIGHT = 40

interface GanttViewProps {
  projection: GanttProjection
  segments: GanttSegment[]
  search: string
  zoom: GanttZoom
  scroll: GanttScroll
  viewportSize: GanttViewportSize
  selectedOperationId: string | null
  dragOperationId: string | null
  scrollRef: RefObject<HTMLDivElement | null>
  onScroll: (event: UIEvent<HTMLDivElement>) => void
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void
  onPointerUp: (event: PointerEvent<HTMLDivElement>) => void
  onPointerCancel: (event: PointerEvent<HTMLDivElement>) => void
  onSegmentPointerDown: (event: PointerEvent<HTMLButtonElement>, operationId: string) => void
  onSegmentKeyDown: (event: KeyboardEvent<HTMLButtonElement>, operationId: string) => void
  onSegmentFocus: (key: string) => void
  onSegmentClick: (operationId: string) => void
}

export function GanttView({
  projection,
  segments,
  search,
  zoom,
  scroll,
  viewportSize,
  selectedOperationId,
  dragOperationId,
  scrollRef,
  onScroll,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onSegmentPointerDown,
  onSegmentKeyDown,
  onSegmentFocus,
  onSegmentClick,
}: GanttViewProps) {
  const resources = useMemo(() => projection.resources ?? [], [projection.resources])
  const operations = useMemo(() => new Map(projection.operations.map(operation => [operation.operationId, operation])), [projection.operations])
  const details = useMemo(() => new Map((projection.operationDetails ?? []).map(detail => [detail.operationId, detail])), [projection.operationDetails])
  const locks = useMemo(() => new Set((projection.locks ?? []).map(lock => lock.operationId)), [projection.locks])
  const fromMs = Date.parse(projection.from ?? projection.generatedAt)
  const toMs = Date.parse(projection.to ?? projection.generatedAt)
  const pixelsPerMs = ganttPixelsPerMs(zoom)
  const totalWidth = Math.max(1, (toMs - fromMs) * pixelsPerMs)
  const rows = verticalSlice({
    scrollTop: scroll.top,
    viewportHeight: viewportSize.height,
    rowHeight: ROW_HEIGHT,
    rowCount: resources.length,
    overscan: 4,
  })
  const time = horizontalSlice({
    scrollLeft: scroll.left,
    viewportWidth: viewportSize.width,
    fromMs,
    toMs,
    pixelsPerMs,
    overscanPx: 100,
  })
  const rowIndexes = Array.from({ length: Math.max(0, rows.endIndex - rows.startIndex) }, (_, index) => rows.startIndex + index)
  const visibleSlotIds = new Set(rowIndexes.map(index => resources[index]!.slotId))
  const normalizedSearch = search.trim().toLocaleLowerCase('fr')
  const visible = visibleSegments(segments, visibleSlotIds, time.fromMs, time.toMs).filter(segment => {
    if (!normalizedSearch) return true
    const operation = operations.get(segment.operationId)
    const detail = details.get(segment.operationId)
    return operation?.code.toLocaleLowerCase('fr').includes(normalizedSearch)
      || operation?.orderId.toLocaleLowerCase('fr').includes(normalizedSearch)
      || detail?.orderReference?.toLocaleLowerCase('fr').includes(normalizedSearch)
  })
  const rowBySlot = new Map(rowIndexes.map(index => [resources[index]!.slotId, index]))
  const timezone = projection.section?.timezone ?? 'UTC'
  const format = (value: string) => new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: timezone,
  }).format(new Date(value))
  const tickMs = zoom === 'hour' ? 3_600_000 : zoom === 'day' ? 6 * 3_600_000 : 86_400_000
  const firstTick = Math.floor(time.fromMs / tickMs) * tickMs
  const ticks = []
  for (let tick = firstTick; tick < time.toMs; tick += tickMs) {
    if (tick >= fromMs && tick <= toMs) ticks.push(tick)
  }
  const links = useMemo(() => {
    const groups = new Map<string, GanttSegment[]>()
    for (const segment of visible) {
      const group = groups.get(segment.operationId) ?? []
      group.push(segment)
      groups.set(segment.operationId, group)
    }
    return [...groups.values()].flatMap(group => {
      if (group.length < 2) return []
      const ordered = [...group].sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt))
      return ordered.slice(1).map((segment, index) => {
        const previous = ordered[index]!
        const previousRow = rowBySlot.get(previous.slotId)
        const currentRow = rowBySlot.get(segment.slotId)
        if (previousRow === undefined || currentRow === undefined) return null
        return {
          key: `${ganttSegmentKey(previous)}-${ganttSegmentKey(segment)}`,
          x1: (Date.parse(previous.endAt) - fromMs) * pixelsPerMs,
          y1: AXIS_HEIGHT + previousRow * ROW_HEIGHT + ROW_HEIGHT / 2,
          x2: (Date.parse(segment.startAt) - fromMs) * pixelsPerMs,
          y2: AXIS_HEIGHT + currentRow * ROW_HEIGHT + ROW_HEIGHT / 2,
        }
      }).filter(link => link !== null)
    })
  }, [visible, rowBySlot, fromMs, pixelsPerMs])
  const referenceMs = Date.parse(projection.zones?.referenceAt ?? projection.generatedAt)
  const frozenEnd = referenceMs + (projection.zones?.frozenUntilSeconds ?? 0) * 1000
  const limitedEnd = referenceMs + (projection.zones?.limitedUntilSeconds ?? 0) * 1000
  const zoneBands = [
    { label: 'Gelée', className: 'zone-frozen', startMs: referenceMs, endMs: frozenEnd },
    { label: 'Limitée', className: 'zone-limited', startMs: frozenEnd, endMs: limitedEnd },
    { label: 'Libre', className: 'zone-free', startMs: limitedEnd, endMs: toMs },
  ]

  return (
    <div
      className="gantt-view"
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      data-window-from={projection.from}
      data-window-to={projection.to}
      data-zoom={zoom}
    >
      <div className="gantt-resource-column" style={{ height: viewportSize.height }} aria-hidden="true">
        <div className="gantt-resource-header">Ressource / slot</div>
        <div className="gantt-resource-viewport">
          <div style={{ transform: `translateY(${-scroll.top}px)` }}>
            {rowIndexes.map(index => {
              const resource = resources[index]!
              return (
                <div
                  className="gantt-resource-label"
                  key={resource.slotId}
                  style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}
                  title={`${resource.resourceCode} — ${resource.label}`}
                >
                  <strong>{resource.resourceCode}</strong>
                  <span>{resource.label}</span>
                  {resource.disabled ? <small>Désactivée</small> : null}
                </div>
              )
            })}
          </div>
        </div>
      </div>
      <div
        ref={scrollRef}
        className="gantt-scroll"
        style={{ height: viewportSize.height }}
        onScroll={onScroll}
        role="grid"
        aria-label="Planning virtualisé des ressources"
        aria-rowcount={resources.length}
      >
        <div className="gantt-canvas" style={{ width: totalWidth, height: AXIS_HEIGHT + rows.totalHeight }}>
          <div className="gantt-axis" style={{ width: totalWidth, height: AXIS_HEIGHT }}>
            {ticks.map(tick => (
              <span
                className="gantt-tick"
                key={tick}
                style={{ left: (tick - fromMs) * pixelsPerMs }}
              >
                {format(new Date(tick).toISOString())}
              </span>
            ))}
          </div>
          <svg className="gantt-links" width={totalWidth} height={AXIS_HEIGHT + rows.totalHeight} aria-hidden="true">
            {links.map(link => <line key={link.key} x1={link.x1} y1={link.y1} x2={link.x2} y2={link.y2} />)}
          </svg>
          {rowIndexes.map(index => {
            const resource = resources[index]!
            const rowSegments = visible.filter(segment => segment.slotId === resource.slotId)
            return (
              <div
                className="gantt-row"
                key={resource.slotId}
                role="row"
                style={{ top: AXIS_HEIGHT + index * ROW_HEIGHT, width: totalWidth, height: ROW_HEIGHT }}
                data-slot-id={resource.slotId}
              >
                {zoneBands.map(zone => {
                  const start = Math.max(zone.startMs, time.fromMs, fromMs)
                  const end = Math.min(zone.endMs, time.toMs, toMs)
                  if (end <= start) return null
                  return (
                    <span
                      className={`gantt-zone ${zone.className}`}
                      key={zone.label}
                      style={{ left: (start - fromMs) * pixelsPerMs, width: (end - start) * pixelsPerMs }}
                      title={`Zone ${zone.label.toLocaleLowerCase('fr')}`}
                    >
                      {end - start > 100 / pixelsPerMs ? zone.label : null}
                    </span>
                  )
                })}
                {resource.exceptions.map(exception => {
                  const start = Math.max(Date.parse(exception.startAt), time.fromMs)
                  const end = Math.min(Date.parse(exception.endAt), time.toMs)
                  if (end <= start) return null
                  return (
                    <span
                      className={`gantt-exception ${exception.kind}`}
                      key={exception.id}
                      style={{ left: (start - fromMs) * pixelsPerMs, width: (end - start) * pixelsPerMs }}
                      title={`${exception.kind === 'closure' ? 'Fermeture' : 'Maintenance'} : ${exception.label}`}
                    >
                      {exception.kind === 'closure' ? 'Fermeture' : 'Maintenance'}
                    </span>
                  )
                })}
                {rowSegments.map(segment => {
                  const operation = operations.get(segment.operationId)
                  const detail = details.get(segment.operationId)
                  const selected = selectedOperationId === segment.operationId
                  const locked = locks.has(segment.operationId)
                  const started = operation?.operationState === 'IN_PROGRESS' || Boolean(detail?.startedAt)
                  const late = Boolean(detail?.dueAt && Date.parse(segment.endAt) > Date.parse(detail.dueAt))
                  const flags = [
                    segment.phases && segment.phases.setup > 0 ? 'Réglage' : null,
                    segment.phases && segment.phases.run > 0 ? 'Marche' : null,
                    late ? 'Retard' : null,
                    started ? 'Démarré' : null,
                    locked ? 'Verrou' : null,
                    selected ? 'Sélection' : null,
                    dragOperationId === segment.operationId ? 'Déplacement proposé' : null,
                  ].filter(flag => flag !== null)
                  const code = operation?.code ?? detail?.operationId ?? segment.operationId
                  const left = (Date.parse(segment.startAt) - fromMs) * pixelsPerMs
                  const width = Math.max(2, (Date.parse(segment.endAt) - Date.parse(segment.startAt)) * pixelsPerMs)
                  return (
                    <button
                      type="button"
                      className={`gantt-segment${selected ? ' selected' : ''}${locked ? ' locked' : ''}${started ? ' started' : ''}${late ? ' late' : ''}${dragOperationId === segment.operationId ? ' proposed' : ''}`}
                      key={ganttSegmentKey(segment)}
                      data-segment-key={ganttSegmentKey(segment)}
                      data-operation-id={segment.operationId}
                      data-end-at={segment.endAt}
                      style={{ left, width, top: 6, height: ROW_HEIGHT - 12 }}
                      title={`${code} · ${format(segment.startAt)} → ${format(segment.endAt)} · ${resource.resourceCode}/${resource.label}${flags.length > 0 ? ` · ${flags.join(', ')}` : ''}`}
                      aria-label={`${code}, ${format(segment.startAt)} à ${format(segment.endAt)}, ${resource.resourceCode}${flags.length > 0 ? `, ${flags.join(', ')}` : ''}`}
                      aria-pressed={selected}
                      onPointerDown={event => onSegmentPointerDown(event, segment.operationId)}
                      onKeyDown={event => onSegmentKeyDown(event, segment.operationId)}
                      onFocus={() => onSegmentFocus(ganttSegmentKey(segment))}
                      onClick={() => onSegmentClick(segment.operationId)}
                    >
                      <span>{code}</span>
                      {flags.length > 0 ? <small>{flags.join(' · ')}</small> : null}
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
