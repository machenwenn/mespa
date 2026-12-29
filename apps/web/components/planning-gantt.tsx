'use client'

import {
  LockResult as LockResultSchema,
  MoveResult as MoveResultSchema,
  PlanProjection as PlanProjectionSchema,
} from '@mespa/contracts'
import { horizontalSlice, keyboardAction, proposeTranslation, verticalSlice } from '@mespa/domain'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
  type UIEvent,
} from 'react'

import { useCsrf } from './command-form'
import { GanttView } from './gantt-view'
import { ScenarioConsole } from './scenario-console'
import {
  ganttPixelsPerMs,
  ganttSegmentKey,
  type GanttConflict,
  type GanttDragState,
  type GanttOperation,
  type GanttOperationDetail,
  type GanttProjection,
  type GanttScroll,
  type GanttSegment,
  type GanttViewport,
  type GanttViewportSize,
  type GanttZoom,
} from './gantt-types'

interface PlanningGanttProps {
  sectionId: string
  initialFrom?: string
  initialTo?: string
  onViewportChange?: (viewport: GanttViewport) => void
}

interface ProblemPayload {
  code?: string
  detail?: string
  violations?: { code?: string; detail?: string }[]
}

class StaleProjectionError extends Error {}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Erreur inattendue'
}

function problemCause(problem: ProblemPayload, fallback: string): { code: string; message: string } {
  const violation = problem.violations?.[0]
  return {
    code: violation?.code ?? problem.code ?? 'CONFLICT',
    message: violation?.detail ?? problem.detail ?? fallback,
  }
}

function initialRange(from?: string, to?: string): { from: string; to: string } {
  const fromMs = from ? Date.parse(from) : Date.now() - 3_600_000
  const toMs = to ? Date.parse(to) : fromMs + 7 * 86_400_000
  return {
    from: new Date(Number.isFinite(fromMs) ? fromMs : Date.now() - 3_600_000).toISOString(),
    to: new Date(Number.isFinite(toMs) ? toMs : Date.now() + 6 * 86_400_000).toISOString(),
  }
}

async function projectionPage(url: string, signal: AbortSignal): Promise<GanttProjection> {
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal })
  const payload = await response.json() as ProblemPayload
  if (!response.ok) {
    if (response.status === 409 || response.status === 412) throw new StaleProjectionError(payload.detail ?? 'Projection périmée')
    throw new Error(payload.detail ?? `Erreur HTTP ${response.status}`)
  }
  return PlanProjectionSchema.parse(payload)
}

async function commandRequest(
  token: string,
  url: string,
  method: 'POST' | 'DELETE',
  body: unknown,
  version: number,
  idempotencyKey: string,
): Promise<{ status: number; payload: unknown }> {
  if (!token) throw new Error('Jeton CSRF indisponible')
  const response = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      'x-mespa-csrf': token,
      'if-match': `"plan-${version}"`,
      'idempotency-key': idempotencyKey,
    },
    body: JSON.stringify(body),
  })
  return { status: response.status, payload: await response.json() }
}

export function PlanningGantt({ sectionId, initialFrom, initialTo, onViewportChange }: PlanningGanttProps) {
  const { token } = useCsrf()
  const [range, setRange] = useState(() => initialRange(initialFrom, initialTo))
  const [fromInput, setFromInput] = useState(range.from)
  const [toInput, setToInput] = useState(range.to)
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [zoom, setZoom] = useState<GanttZoom>('day')
  const [projection, setProjection] = useState<GanttProjection | null>(null)
  const [loading, setLoading] = useState(true)
  const [preparing, setPreparing] = useState(false)
  const [pendingCommand, setPendingCommand] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [sync, setSync] = useState('chargement')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [lockRequested, setLockRequested] = useState(false)
  const [dateInput, setDateInput] = useState(range.from)
  const [drag, setDrag] = useState<GanttDragState | null>(null)
  const [conflict, setConflict] = useState<GanttConflict | null>(null)
  const [assignSlotId, setAssignSlotId] = useState('')
  const [assignStartAt, setAssignStartAt] = useState(range.from)
  const [scroll, setScroll] = useState<GanttScroll>({ top: 0, left: 0 })
  const [viewportSize, setViewportSize] = useState<GanttViewportSize>({ width: 900, height: 480 })
  const [streamGeneration, setStreamGeneration] = useState(0)
  const projectionRef = useRef<GanttProjection | null>(null)
  const versionRef = useRef(0)
  const dragRef = useRef<GanttDragState | null>(null)
  const preparationGenerationRef = useRef(0)
  const selectedIdRef = useRef<string | null>(null)
  const selectionCacheRef = useRef<{ operation?: GanttOperation; detail?: GanttOperationDetail }>({})
  const loadProjectionRef = useRef<(force?: boolean) => Promise<void>>(async () => {})
  const abortRef = useRef<AbortController | null>(null)
  const scrollElementRef = useRef<HTMLDivElement | null>(null)
  const scrollAnchorRef = useRef<GanttScroll>({ top: 0, left: 0 })
  const focusKeyRef = useRef<string | null>(null)
  const pendingRefreshRef = useRef(false)
  const lastEventRef = useRef(0)
  const seenEventsRef = useRef(new Set<number>())
  const streamSectionRef = useRef(sectionId)
  const streamOpenRef = useRef(false)
  const mountedRef = useRef(true)

  projectionRef.current = projection
  versionRef.current = projection?.version ?? 0
  selectedIdRef.current = selectedId

  const updateDrag = useCallback((next: GanttDragState | null) => {
    dragRef.current = next
    setDrag(next)
  }, [])

  const loadProjection = useCallback(async (force = false) => {
    if (!mountedRef.current) return
    if (dragRef.current && !force) {
      pendingRefreshRef.current = true
      setSync('périmé')
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setError(null)
    const fetchPages = async (): Promise<GanttProjection> => {
      const segments = new Map<string, GanttSegment>()
      const operations = new Map<string, GanttOperation>()
      const details = new Map<string, GanttOperationDetail>()
      const unplaced = new Map<string, GanttProjection['unplaced'][number]>()
      let first: GanttProjection | null = null
      let cursor: string | undefined
      do {
        const params = new URLSearchParams({
          from: range.from,
          to: range.to,
          limit: '1000',
        })
        if (search) params.set('search', search)
        if (cursor) params.set('cursor', cursor)
        const page = await projectionPage(`/api/v1/sections/${sectionId}/plan?${params.toString()}`, controller.signal)
        if (first && (page.version !== first.version || page.sourceRevision !== first.sourceRevision)) {
          throw new StaleProjectionError('La révision a changé pendant la lecture paginée')
        }
        first ??= page
        for (const segment of page.segments) segments.set(ganttSegmentKey(segment), segment)
        for (const operation of page.operations) operations.set(operation.operationId, operation)
        for (const detail of page.operationDetails ?? []) details.set(detail.operationId, detail)
        for (const operation of page.unplaced) unplaced.set(operation.operationId, operation)
        cursor = page.nextCursor
      } while (cursor)
      if (!first) throw new Error('Projection absente')
      return {
        ...first,
        segments: [...segments.values()],
        operations: [...operations.values()],
        operationDetails: [...details.values()],
        unplaced: [...unplaced.values()],
        nextCursor: undefined,
      }
    }
    try {
      let aggregated: GanttProjection
      try {
        aggregated = await fetchPages()
      } catch (caught) {
        if (!(caught instanceof StaleProjectionError)) throw caught
        aggregated = await fetchPages()
      }
      if (controller.signal.aborted || !mountedRef.current) return
      setProjection(aggregated)
      setSync(streamOpenRef.current ? 'connecté' : 'repli périodique')
      requestAnimationFrame(() => {
        const element = scrollElementRef.current
        const anchor = { ...scrollAnchorRef.current }
        const focusKey = focusKeyRef.current
        if (element) {
          element.scrollTop = anchor.top
          element.scrollLeft = anchor.left
          setScroll(anchor)
        }
        if (focusKey) {
          const target = document.querySelector<HTMLElement>(`[data-segment-key="${CSS.escape(focusKey)}"]`)
          target?.focus({ preventScroll: true })
        }
      })
    } catch (caught) {
      if (controller.signal.aborted) return
      setError(errorText(caught))
      setSync(current => !navigator.onLine ? 'hors ligne' : streamOpenRef.current ? 'périmé' : current === 'chargement' ? 'repli périodique' : current)
    } finally {
      if (abortRef.current === controller) setLoading(false)
    }
  }, [range, search, sectionId])

  useEffect(() => {
    loadProjectionRef.current = loadProjection
    void loadProjection(false)
  }, [loadProjection])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    const element = scrollElementRef.current
    if (!element) return
    const observer = new ResizeObserver(entries => {
      const rectangle = entries[0]?.contentRect
      if (rectangle) setViewportSize({ width: Math.max(1, rectangle.width), height: Math.max(240, rectangle.height) })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [projection])

  useEffect(() => {
    onViewportChange?.({ from: range.from, to: range.to, zoom, scrollLeft: scroll.left, scrollTop: scroll.top })
  }, [onViewportChange, range, scroll, zoom])

  useEffect(() => {
    if (streamSectionRef.current !== sectionId) {
      streamSectionRef.current = sectionId
      lastEventRef.current = 0
      seenEventsRef.current.clear()
    }
    let fallback: ReturnType<typeof setInterval> | undefined
    let fallbackPolls = 0
    const stopFallback = () => {
      if (fallback) clearInterval(fallback)
      fallback = undefined
    }
    const query = lastEventRef.current > 0 ? `?lastEventId=${lastEventRef.current}` : ''
    const source = new EventSource(`/api/v1/sections/${sectionId}/events${query}`)
    const onOffline = () => {
      streamOpenRef.current = false
      setSync('hors ligne')
    }
    const onOnline = () => {
      setSync('reconnexion')
      setStreamGeneration(generation => generation + 1)
    }
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    const refresh = () => {
      if (dragRef.current) {
        pendingRefreshRef.current = true
        setSync('périmé')
      } else {
        void loadProjectionRef.current(false)
      }
    }
    const onEvent = (event: MessageEvent) => {
      const id = Number(event.lastEventId)
      if (Number.isSafeInteger(id) && id > 0) {
        if (seenEventsRef.current.has(id)) return
        seenEventsRef.current.add(id)
        if (seenEventsRef.current.size > 2000) {
          const oldest = seenEventsRef.current.values().next().value
          if (oldest !== undefined) seenEventsRef.current.delete(oldest)
        }
        lastEventRef.current = Math.max(lastEventRef.current, id)
      }
      if (event.type === 'plan.reset') {
        lastEventRef.current = 0
        seenEventsRef.current.clear()
        source.close()
        setSync('reconnexion')
        setStreamGeneration(generation => generation + 1)
        return
      }
      if (['plan.committed', 'lock.changed', 'simulation.stale'].includes(event.type)) refresh()
      if (event.type === 'job.finished') setNotice('Un calcul est terminé. Une nouvelle simulation peut être relue.')
    }
    source.onopen = () => {
      streamOpenRef.current = true
      fallbackPolls = 0
      stopFallback()
      setSync('connecté')
      if (projectionRef.current) void loadProjectionRef.current(false)
    }
    source.onerror = () => {
      streamOpenRef.current = false
      setSync('reconnexion')
      if (fallbackPolls >= 6) {
        setSync('hors ligne')
        stopFallback()
        return
      }
      if (!fallback) {
        fallback = setInterval(() => {
          fallbackPolls += 1
          if (fallbackPolls > 6) {
            setSync('hors ligne')
            stopFallback()
            return
          }
          setSync('repli périodique')
          void loadProjectionRef.current(false)
        }, 10_000)
      }
    }
    for (const type of ['plan.committed', 'lock.changed', 'simulation.stale', 'job.progress', 'job.finished', 'plan.reset']) {
      source.addEventListener(type, onEvent)
    }
    return () => {
      streamOpenRef.current = false
      stopFallback()
      source.close()
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
      for (const type of ['plan.committed', 'lock.changed', 'simulation.stale', 'job.progress', 'job.finished', 'plan.reset']) {
        source.removeEventListener(type, onEvent)
      }
    }
  }, [sectionId, streamGeneration])

  const selectOperation = useCallback((operationId: string) => {
    const current = projectionRef.current
    const operation = current?.operations.find(candidate => candidate.operationId === operationId)
    const detail = current?.operationDetails?.find(candidate => candidate.operationId === operationId)
    selectionCacheRef.current = { operation, detail }
    setSelectedId(operationId)
    setConflict(null)
    if (operation && !operation.placed) {
      setAssignSlotId(operation.slotIds[0] ?? '')
      setAssignStartAt(current?.from ?? range.from)
    }
    const first = current?.segments.filter(segment => segment.operationId === operationId).sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt))[0]
    if (first) setDateInput(first.startAt)
  }, [range.from])

  const prepareDrag = useCallback(async (
    operationId: string,
    pointerId: number | null,
    startX: number,
    initialDeltaSeconds = 0,
  ): Promise<GanttDragState | null> => {
    const generation = ++preparationGenerationRef.current
    const current = projectionRef.current
    if (!current) return null
    if (!current.permissions?.includes('planning.move')) {
      setError('Le droit planning.move est requis.')
      return null
    }
    setPreparing(true)
    setError(null)
    try {
      const segments: GanttSegment[] = []
      let cursor: string | undefined
      do {
        const params = new URLSearchParams({
          from: range.from,
          to: range.to,
          operationId,
          limit: '1000',
        })
        if (cursor) params.set('cursor', cursor)
        const response = await fetch(`/api/v1/sections/${sectionId}/plan?${params.toString()}`, { credentials: 'same-origin', cache: 'no-store' })
        const payload = await response.json() as ProblemPayload
        if (!response.ok) throw new Error(payload.detail ?? `Erreur HTTP ${response.status}`)
        const page = PlanProjectionSchema.parse(payload)
        if (page.version !== current.version || page.sourceRevision !== current.sourceRevision) {
          throw new StaleProjectionError('Le plan a changé pendant la préparation du geste')
        }
        segments.push(...page.segments)
        cursor = page.nextCursor
      } while (cursor)
      if (generation !== preparationGenerationRef.current) return null
      if (versionRef.current !== current.version) throw new StaleProjectionError('Le plan a changé pendant la préparation du geste')
      if (segments.length === 0) {
        setError('Opération non placée : utilisez la commande distincte d’affectation initiale.')
        return null
      }
      const ordered = [...segments].sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt))
      const firstStartAt = ordered[0]!.startAt
      const proposedStartAt = new Date(Date.parse(firstStartAt) + initialDeltaSeconds * 1000).toISOString()
      const next: GanttDragState = {
        operationId,
        version: current.version,
        sourceRevision: current.sourceRevision ?? '',
        originalSegments: ordered,
        firstStartAt,
        proposedStartAt,
        deltaSeconds: initialDeltaSeconds,
        pointerId,
        startX,
        moved: initialDeltaSeconds !== 0,
        idempotencyKey: crypto.randomUUID(),
      }
      pendingRefreshRef.current = false
      updateDrag(next)
      setSelectedId(operationId)
      setDateInput(proposedStartAt)
      return next
    } catch (caught) {
      if (generation !== preparationGenerationRef.current) return null
      const message = errorText(caught)
      setError(message)
      if (caught instanceof StaleProjectionError) {
        setConflict({ operationId, startAt: dateInput, version: current.version, status: 409, code: 'REVISION_STALE', message })
        await loadProjectionRef.current(true)
      }
      return null
    } finally {
      if (generation === preparationGenerationRef.current) setPreparing(false)
    }
  }, [dateInput, range, sectionId, updateDrag])

  const cancelDrag = useCallback(() => {
    preparationGenerationRef.current += 1
    setPreparing(false)
    updateDrag(null)
    if (pendingRefreshRef.current) {
      pendingRefreshRef.current = false
      void loadProjectionRef.current(true)
    }
  }, [updateDrag])

  const submitMove = useCallback(async (intention: GanttDragState) => {
    if (intention.deltaSeconds === 0) {
      setNotice('Aucun décalage : aucune écriture effectuée.')
      cancelDrag()
      return
    }
    if (!reason.trim()) {
      setError('Le motif est obligatoire avant le déplacement.')
      return
    }
    setPendingCommand(true)
    setError(null)
    try {
      const result = await commandRequest(
        token,
        `/api/v1/operations/${intention.operationId}/move`,
        'POST',
        { schemaVersion: 1, startAt: intention.proposedStartAt, lock: lockRequested, reason: reason.trim() },
        intention.version,
        intention.idempotencyKey,
      )
      if (result.status < 200 || result.status >= 300) {
        const problem = result.payload as ProblemPayload
        const cause = problemCause(problem, 'Déplacement refusé')
        setConflict({
          operationId: intention.operationId,
          startAt: intention.proposedStartAt,
          version: intention.version,
          status: result.status,
          code: cause.code,
          message: cause.message,
        })
        updateDrag(null)
        await loadProjectionRef.current(true)
        return
      }
      const moved = MoveResultSchema.parse(result.payload)
      setNotice(`Déplacement confirmé en version ${moved.planVersion} (${intention.deltaSeconds} s).`)
      setConflict(null)
      updateDrag(null)
      await loadProjectionRef.current(true)
    } catch (caught) {
      setConflict({
        operationId: intention.operationId,
        startAt: intention.proposedStartAt,
        version: intention.version,
        status: 0,
        code: 'NETWORK',
        message: errorText(caught),
      })
      updateDrag(null)
    } finally {
      setPendingCommand(false)
    }
  }, [cancelDrag, lockRequested, reason, token, updateDrag])

  const retryConflict = useCallback(async () => {
    if (!conflict) return
    const prepared = await prepareDrag(conflict.operationId, null, 0)
    if (!prepared) return
    const deltaSeconds = (Date.parse(conflict.startAt) - Date.parse(prepared.firstStartAt)) / 1000
    if (!Number.isInteger(deltaSeconds)) {
      setError('La date conservée ne respecte pas la seconde entière UTC.')
      return
    }
    const intention = { ...prepared, proposedStartAt: conflict.startAt, deltaSeconds, moved: true }
    updateDrag(intention)
    await submitMove(intention)
  }, [conflict, prepareDrag, submitMove, updateDrag])

  const onSegmentPointerDown = useCallback((event: PointerEvent<HTMLButtonElement>, operationId: string) => {
    if (event.button !== 0 || pendingCommand) return
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    focusKeyRef.current = event.currentTarget.dataset.segmentKey ?? null
    selectOperation(operationId)
    void prepareDrag(operationId, event.pointerId, event.clientX)
  }, [pendingCommand, prepareDrag, selectOperation])

  const onPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    const deltaPixels = event.clientX - current.startX
    if (!current.moved && Math.abs(deltaPixels) < 4) return
    const deltaSeconds = Math.round(deltaPixels / ganttPixelsPerMs(zoom) / 1000)
    const proposedStartAt = new Date(Date.parse(current.firstStartAt) + deltaSeconds * 1000).toISOString()
    updateDrag({ ...current, deltaSeconds, proposedStartAt, moved: true })
    setDateInput(proposedStartAt)
  }, [updateDrag, zoom])

  const onPointerUp = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    if (current.moved && current.deltaSeconds !== 0) void submitMove(current)
    else cancelDrag()
  }, [cancelDrag, submitMove])

  const onPointerCancel = useCallback(() => cancelDrag(), [cancelDrag])

  const onSegmentKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>, operationId: string) => {
    const action = keyboardAction(event)
    if (action.type === 'none') return
    event.preventDefault()
    focusKeyRef.current = event.currentTarget.dataset.segmentKey ?? null
    if (action.type === 'cancel') {
      cancelDrag()
      return
    }
    const current = dragRef.current
    if (current) {
      if (action.type === 'apply') {
        if (current.deltaSeconds !== 0) void submitMove(current)
        return
      }
      const deltaSeconds = current.deltaSeconds + action.deltaSeconds
      const proposedStartAt = new Date(Date.parse(current.firstStartAt) + deltaSeconds * 1000).toISOString()
      updateDrag({ ...current, deltaSeconds, proposedStartAt, moved: true })
      setDateInput(proposedStartAt)
      return
    }
    if (action.type === 'move') {
      selectOperation(operationId)
      void prepareDrag(operationId, null, 0, action.deltaSeconds)
    }
  }, [cancelDrag, prepareDrag, selectOperation, submitMove, updateDrag])

  const submitDate = useCallback(async (event: FormEvent) => {
    event.preventDefault()
    if (!selectedId) {
      setError('Sélectionnez une opération avant de saisir une date.')
      return
    }
    if (!Number.isFinite(Date.parse(dateInput))) {
      setError('Date ISO 8601 avec décalage explicite requise.')
      return
    }
    const prepared = await prepareDrag(selectedId, null, 0)
    if (!prepared) return
    const deltaSeconds = (Date.parse(dateInput) - Date.parse(prepared.firstStartAt)) / 1000
    if (!Number.isInteger(deltaSeconds)) {
      setError('La translation doit être un nombre entier de secondes UTC.')
      return
    }
    const intention = { ...prepared, proposedStartAt: new Date(dateInput).toISOString(), deltaSeconds, moved: true }
    updateDrag(intention)
    await submitMove(intention)
  }, [dateInput, prepareDrag, selectedId, submitMove, updateDrag])

  const submitAssign = useCallback(async (event: FormEvent) => {
    event.preventDefault()
    if (!selectedId || !projection) return
    if (!assignSlotId || !Number.isFinite(Date.parse(assignStartAt)) || !reason.trim()) {
      setError('Slot, date ISO et motif sont requis pour l’affectation initiale.')
      return
    }
    setPendingCommand(true)
    setError(null)
    try {
      const result = await commandRequest(token, `/api/v1/operations/${selectedId}/assign`, 'POST', {
        schemaVersion: 1,
        slotId: assignSlotId,
        startAt: new Date(assignStartAt).toISOString(),
        lock: lockRequested,
        reason: reason.trim(),
      }, projection.version, crypto.randomUUID())
      if (result.status < 200 || result.status >= 300) {
        const problem = result.payload as ProblemPayload
        const cause = problemCause(problem, 'Affectation refusée')
        setConflict({ operationId: selectedId, startAt: assignStartAt, version: projection.version, status: result.status, code: cause.code, message: cause.message })
        await loadProjectionRef.current(true)
        return
      }
      const assigned = MoveResultSchema.parse(result.payload)
      setNotice(`Affectation initiale confirmée en version ${assigned.planVersion}.`)
      setConflict(null)
      await loadProjectionRef.current(true)
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setPendingCommand(false)
    }
  }, [assignSlotId, assignStartAt, lockRequested, projection, reason, selectedId, token])

  const submitLock = useCallback(async () => {
    if (!selectedId || !projection || !reason.trim()) {
      setError('Sélection et motif sont requis pour le verrou.')
      return
    }
    setPendingCommand(true)
    try {
      const result = await commandRequest(token, `/api/v1/operations/${selectedId}/locks`, 'POST', {
        schemaVersion: 1,
        reason: reason.trim(),
      }, projection.version, crypto.randomUUID())
      if (result.status < 200 || result.status >= 300) {
        const problem = result.payload as ProblemPayload
        setError(problem.detail ?? 'Verrou refusé')
        await loadProjectionRef.current(true)
        return
      }
      const lock = LockResultSchema.parse(result.payload)
      setNotice(`Verrou ${lock.lockId} posé avec le motif et la version ${lock.planVersion}.`)
      await loadProjectionRef.current(true)
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setPendingCommand(false)
    }
  }, [projection, reason, selectedId, token])

  const submitUnlock = useCallback(async () => {
    if (!selectedId || !projection || !reason.trim()) {
      setError('Sélection et motif sont requis pour retirer le verrou.')
      return
    }
    const lock = projection.locks?.find(candidate => candidate.operationId === selectedId)
    if (!lock) return
    setPendingCommand(true)
    try {
      const result = await commandRequest(token, `/api/v1/locks/${lock.lockId}`, 'DELETE', {
        schemaVersion: 1,
        reason: reason.trim(),
      }, projection.version, crypto.randomUUID())
      if (result.status < 200 || result.status >= 300) {
        const problem = result.payload as ProblemPayload
        setError(problem.detail ?? 'Retrait du verrou refusé')
        await loadProjectionRef.current(true)
        return
      }
      setNotice('Verrou retiré avec motif et audit.')
      await loadProjectionRef.current(true)
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setPendingCommand(false)
    }
  }, [projection, reason, selectedId, token])

  const loadMoreUnplaced = useCallback(async () => {
    const current = projectionRef.current
    if (!current?.unplacedNextCursor) return
    setPreparing(true)
    setError(null)
    try {
      const params = new URLSearchParams({
        from: range.from,
        to: range.to,
        limit: '1',
        unplacedLimit: '50',
        unplacedCursor: current.unplacedNextCursor,
      })
      if (search) params.set('search', search)
      const page = await projectionPage(`/api/v1/sections/${sectionId}/plan?${params.toString()}`, new AbortController().signal)
      if (page.version !== current.version || page.sourceRevision !== current.sourceRevision) {
        throw new StaleProjectionError('Les opérations non placées ont changé pendant la pagination')
      }
      const unplaced = new Map(current.unplaced.map(operation => [operation.operationId, operation]))
      const operations = new Map(current.operations.map(operation => [operation.operationId, operation]))
      const details = new Map((current.operationDetails ?? []).map(detail => [detail.operationId, detail]))
      for (const operation of page.unplaced) unplaced.set(operation.operationId, operation)
      for (const operation of page.operations) operations.set(operation.operationId, operation)
      for (const detail of page.operationDetails ?? []) details.set(detail.operationId, detail)
      setProjection({
        ...current,
        unplaced: [...unplaced.values()],
        operations: [...operations.values()],
        operationDetails: [...details.values()],
        unplacedNextCursor: page.unplacedNextCursor,
        unplacedTotal: page.unplacedTotal,
      })
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setPreparing(false)
    }
  }, [range, search, sectionId])

  const displaySegments = useMemo(() => {
    if (!projection) return []
    if (!drag) return projection.segments
    const translated = proposeTranslation(drag.originalSegments, drag.operationId, drag.proposedStartAt)
    if (!translated) return projection.segments
    return [
      ...projection.segments.filter(segment => segment.operationId !== drag.operationId),
      ...translated.segments,
    ]
  }, [drag, projection])

  const selectedOperation = projection?.operations.find(operation => operation.operationId === selectedId)
    ?? (selectedId ? selectionCacheRef.current.operation : undefined)
  const selectedDetail = projection?.operationDetails?.find(detail => detail.operationId === selectedId)
    ?? (selectedId ? selectionCacheRef.current.detail : undefined)
  const selectedLock = projection?.locks?.find(lock => lock.operationId === selectedId)
  const canMove = projection?.permissions?.includes('planning.move') ?? false
  const canLock = projection?.permissions?.includes('planning.lock') ?? false
  const pixelsPerMs = ganttPixelsPerMs(zoom)
  const fromMs = Date.parse(projection?.from ?? range.from)
  const toMs = Date.parse(projection?.to ?? range.to)
  const visibleTime = horizontalSlice({ scrollLeft: scroll.left, viewportWidth: viewportSize.width, fromMs, toMs, pixelsPerMs, overscanPx: 0 })
  const visibleRows = verticalSlice({ scrollTop: scroll.top, viewportHeight: viewportSize.height, rowHeight: 48, rowCount: projection?.resources?.length ?? 0, overscan: 0 })
  const visibleSlotIds = new Set((projection?.resources ?? []).slice(visibleRows.startIndex, visibleRows.endIndex).map(resource => resource.slotId))
  const syncLabel = {
    chargement: 'Chargement',
    connecté: 'Synchronisé par SSE',
    reconnexion: 'Connexion perdue, reconnexion…',
    'repli périodique': 'Repli périodique borné',
    'hors ligne': 'Hors ligne, nouvelle tentative SSE active',
    'périmé': 'Données périmées, relecture requise',
  }[sync] ?? sync

  return (
    <section className="planning-gantt" data-testid="gantt-root" data-loaded-version={projection?.version ?? 'none'} data-csrf-ready={Boolean(token)}>
      <header className="gantt-context">
        <div>
          <h1>Planning — {projection?.section?.name ?? projection?.section?.code ?? sectionId.slice(0, 8)}</h1>
          <p data-testid="plan-version">Version {projection?.version ?? '…'} · {projection?.section?.timezone ?? 'fuseau en chargement'} · {projection?.segments.length ?? 0} segment(s) chargé(s)</p>
        </div>
        <strong role="status" data-testid="sync-state" className={`sync-state ${sync.replaceAll(' ', '-')}`}>{syncLabel}</strong>
      </header>

      <div className="gantt-toolbar" aria-label="Contexte et filtres du planning">
        <label>Début ISO avec décalage<input value={fromInput} onChange={event => setFromInput(event.target.value)} data-testid="window-from" /></label>
        <label>Fin ISO avec décalage<input value={toInput} onChange={event => setToInput(event.target.value)} data-testid="window-to" /></label>
        <button type="button" onClick={() => {
          if (!Number.isFinite(Date.parse(fromInput)) || !Number.isFinite(Date.parse(toInput)) || Date.parse(toInput) <= Date.parse(fromInput)) {
            setError('Période ISO invalide.')
            return
          }
          setRange({ from: new Date(fromInput).toISOString(), to: new Date(toInput).toISOString() })
        }}>Appliquer la période</button>
        <label>Zoom
          <select value={zoom} onChange={event => setZoom(event.target.value as GanttZoom)} data-testid="zoom">
            <option value="hour">Heure</option>
            <option value="day">Jour</option>
            <option value="week">Semaine</option>
          </select>
        </label>
        <form onSubmit={event => { event.preventDefault(); setSearch(searchInput.trim()) }} role="search">
          <label>Recherche OF ou opération<input value={searchInput} onChange={event => setSearchInput(event.target.value)} data-testid="search" /></label>
          <button type="submit">Filtrer</button>
        </form>
        <button type="button" onClick={() => void loadProjectionRef.current(false)} disabled={loading}>Relire</button>
      </div>

      {error ? <div className="error" role="alert">{error}</div> : null}
      {notice ? <div className="success" role="status">{notice}</div> : null}
      {projection?.warnings?.map(warning => <div className="empty" role="status" key={warning}>{warning}</div>)}
      {loading && !projection ? <p role="status">Chargement de la projection bornée…</p> : null}
      {projection && projection.resources?.length === 0 ? <p className="empty">Aucune ressource dans cette section.</p> : null}
      {projection && projection.segments.length === 0 ? <p className="empty">Aucun segment dans cette fenêtre. Les opérations non placées restent disponibles ci-dessous.</p> : null}
      {projection ? (
        <GanttView
          projection={projection}
          segments={displaySegments}
          search={search}
          zoom={zoom}
          scroll={scroll}
          viewportSize={viewportSize}
          selectedOperationId={selectedId}
          dragOperationId={drag?.operationId ?? null}
          scrollRef={scrollElementRef}
          onScroll={(event: UIEvent<HTMLDivElement>) => {
            scrollElementRef.current = event.currentTarget
            const next = { top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft }
            scrollAnchorRef.current = next
            setScroll(next)
          }}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onSegmentPointerDown={onSegmentPointerDown}
          onSegmentKeyDown={onSegmentKeyDown}
          onSegmentFocus={key => { focusKeyRef.current = key }}
          onSegmentClick={selectOperation}
        />
      ) : null}
      <p className="gantt-legend">Zones : gelée, limitée et libre. Fonds textuels : fermetures et maintenances. Les segments d’une même opération sont reliés. Aucune poignée de redimensionnement n’est disponible.</p>

      <div className="gantt-detail-grid">
        <section className="card" aria-labelledby="detail-operation">
          <h2 id="detail-operation">Détail et commandes</h2>
          {!selectedId ? <p>Sélectionnez un segment ou une opération non placée.</p> : (
            <>
              <h3>{selectedOperation?.code ?? selectedDetail?.operationId ?? selectedId}</h3>
              <dl>
                <div><dt>OF</dt><dd>{selectedDetail?.orderReference ?? selectedOperation?.orderId ?? selectedDetail?.orderId}</dd></div>
                <div><dt>Charge</dt><dd>{selectedOperation?.remainingSeconds ?? '…'} s restantes / {selectedOperation?.durationSeconds ?? '…'} s</dd></div>
                <div><dt>Quantité</dt><dd>{selectedDetail ? `${selectedDetail.quantity} ${selectedDetail.unit}` : 'non chargée'}</dd></div>
                <div><dt>Avancement</dt><dd>{selectedOperation?.operationState ?? 'inconnu'}{selectedDetail?.progress ? ` · ${selectedDetail.progress.quantityConforme ?? 0} conformes · ${selectedDetail.progress.remainingSeconds ?? '…'} s · ${selectedDetail.progress.motive}` : ''}</dd></div>
              </dl>
              {selectedDetail?.waitingReasons.length ? (
                <ul>{selectedDetail.waitingReasons.map(reasonItem => <li key={`${reasonItem.code}-${reasonItem.detail}`}>{reasonItem.code} : {reasonItem.detail}</li>)}</ul>
              ) : null}
              {projection?.dependencies?.filter(dependency => dependency.operationId === selectedId).map(dependency => (
                <p key={`${dependency.operationId}-${dependency.predecessorOperationId}`}>Prédécesseur {dependency.predecessorOperationId} · section {dependency.predecessorSectionId}{dependency.external ? ' · dépendance externe en lecture seule' : ''} · délai {dependency.delaySeconds} s</p>
              ))}
              {selectedLock ? <p className="permissions">Verrou par {selectedLock.authorName} · version {selectedLock.planVersion} · {selectedLock.motive}</p> : null}
              <form onSubmit={submitDate}>
                <label>Nouveau début ISO avec décalage<input value={dateInput} onChange={event => setDateInput(event.target.value)} data-testid="move-date" /></label>
                <label>Motif de la commande<input value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} data-testid="move-reason" /></label>
                <label className="inline"><input type="checkbox" checked={lockRequested} onChange={event => setLockRequested(event.target.checked)} data-testid="move-lock" />Verrouiller dans la même transaction</label>
                <button type="submit" disabled={!canMove || preparing || pendingCommand} data-testid="move-submit">Déplacer à cette date</button>
                {selectedOperation?.placed && canLock && !selectedLock ? <button type="button" onClick={() => void submitLock()} disabled={pendingCommand} data-testid="lock-submit">Poser le verrou</button> : null}
                {selectedLock && canLock ? <button type="button" onClick={() => void submitUnlock()} disabled={pendingCommand} data-testid="unlock-submit">Retirer le verrou</button> : null}
              </form>
              <p>Clavier : flèches pour proposer ±1 h, Maj + flèches pour ±24 h, Entrée pour confirmer, Échap pour annuler sans écriture. Le glissement horizontal utilise la même commande.</p>
              {drag ? <p role="status" data-testid="drag-proposal">Proposition : {drag.deltaSeconds} s · nouveau début {drag.proposedStartAt} · version initiale {drag.version}</p> : null}
              {conflict ? (
                <div className="error" role="alert" data-testid="conflict">
                  <strong>Conflit {conflict.code} ({conflict.status || 'réseau'}) : {conflict.message}</strong>
                  <p>Intention conservée : opération {conflict.operationId}, début {conflict.startAt}, version initiale {conflict.version}. L’état courant a été relu. Une nouvelle confirmation est obligatoire.</p>
                  {selectedOperation?.placed ? (
                    <button type="button" onClick={() => void retryConflict()} disabled={preparing || pendingCommand}>Relire et confirmer l’intention</button>
                  ) : <p>Utilisez « Affecter initialement » pour une nouvelle confirmation distincte.</p>}
                </div>
              ) : null}
            </>
          )}
        </section>

        <section className="card" aria-labelledby="unplaced-operations">
          <h2 id="unplaced-operations">Opérations non placées</h2>
          <p>{projection?.unplacedTotal ?? 0} opération(s) correspondant au filtre.</p>
          <ul className="unplaced-list" data-testid="unplaced-list">
            {projection?.unplaced.map(operation => {
              const detail = projection.operationDetails?.find(candidate => candidate.operationId === operation.operationId)
              const basic = projection.operations.find(candidate => candidate.operationId === operation.operationId)
              return (
                <li key={operation.operationId}>
                  <button type="button" onClick={() => selectOperation(operation.operationId)}>{basic?.code ?? operation.operationId} · {detail?.orderReference ?? operation.orderId}</button>
                  <small>{operation.reasons.map(reasonItem => `${reasonItem.code} : ${reasonItem.detail}`).join(' · ')}</small>
                </li>
              )
            })}
          </ul>
          {projection?.unplacedNextCursor ? <button type="button" onClick={() => void loadMoreUnplaced()} disabled={preparing}>Charger les opérations non placées suivantes</button> : null}
          {selectedOperation && !selectedOperation.placed ? (
            <form onSubmit={submitAssign}>
              <h3>Affectation initiale distincte</h3>
              <label>Slot éligible
                <select value={assignSlotId} onChange={event => setAssignSlotId(event.target.value)} data-testid="assign-slot">
                  {selectedOperation.slotIds.map(slotId => <option key={slotId} value={slotId}>{projection?.resources?.find(resource => resource.slotId === slotId)?.resourceCode ?? slotId}</option>)}
                </select>
              </label>
              <label>Début ISO avec décalage<input value={assignStartAt} onChange={event => setAssignStartAt(event.target.value)} data-testid="assign-start" /></label>
              <p>La fin et les phases sont calculées depuis la charge figée par le serveur.</p>
              <button type="submit" disabled={!canMove || pendingCommand || !assignSlotId} data-testid="assign-submit">Affecter initialement</button>
            </form>
          ) : null}
        </section>
      </div>

      <section aria-labelledby="capacity-title">
        <h2 id="capacity-title">Charge machine et effectifs agrégés</h2>
        <div className="gantt-aggregates">
          <div className="table-scroll">
            <table>
              <caption>Charge rapportée au temps ouvré, coupée à la fenêtre</caption>
              <thead><tr><th>Slot</th><th>Charge</th><th>Disponible</th><th>Taux</th><th>État</th></tr></thead>
              <tbody>{projection?.slotLoads?.filter(load => visibleSlotIds.has(load.slotId)).map(load => {
                const resource = projection.resources?.find(candidate => candidate.slotId === load.slotId)
                return <tr key={load.slotId}><td>{resource?.resourceCode} / {resource?.label}</td><td>{load.loadSeconds} s</td><td>{load.availableSeconds === null ? 'absente' : `${load.availableSeconds} s`}</td><td>{load.utilizationRatio === null ? 'non calculable' : `${(load.utilizationRatio * 100).toFixed(1)} %`}</td><td>{load.capacityState === 'unknown' ? 'Capacité absente' : load.capacityState === 'zero' ? 'Capacité nulle' : 'Disponible'}</td></tr>
              })}</tbody>
            </table>
          </div>
          <div className="table-scroll">
            <table>
              <caption>Effectifs par groupe et par plage, segments coupés sans modification</caption>
              <thead><tr><th>Groupe</th><th>Plage</th><th>Demande</th><th>Disponible</th><th>État</th></tr></thead>
              <tbody>{projection?.workforceCurve?.filter(interval => Date.parse(interval.endAt) > visibleTime.fromMs && Date.parse(interval.startAt) < visibleTime.toMs).map(interval => <tr key={`${interval.poolId}-${interval.startAt}-${interval.endAt}`}><td>{interval.poolCode}</td><td>{new Date(interval.startAt).toLocaleString('fr-FR', { timeZone: projection.section?.timezone })} → {new Date(interval.endAt).toLocaleString('fr-FR', { timeZone: projection.section?.timezone })}</td><td>{interval.demand ?? 'phases absentes'}</td><td>{interval.available ?? 'inconnue'}</td><td>{interval.status}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      </section>

      {projection ? (
        <ScenarioConsole
          sectionId={sectionId}
          projection={projection}
          range={range}
          onRefreshPlan={async () => loadProjectionRef.current(true)}
          onSourceOperation={operationId => {
            selectOperation(operationId)
            document.getElementById('detail-operation')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }}
        />
      ) : null}
    </section>
  )
}
