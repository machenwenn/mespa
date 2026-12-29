import type {
  PhaseSeconds,
  PlanInput,
  PlanOperation,
  PlanSegment,
  Violation,
  WorkforceGroupProjection,
  WorkforceIntervalProjection,
} from './plan.js'

const PHASES = ['setup', 'startup', 'run', 'unallocated'] as const

type Phase = typeof PHASES[number]
type WorkforceNeedPhase = Exclude<Phase, 'unallocated'>

interface DemandInterval {
  start: number
  end: number
  count: number
  operationId: string
  committed: boolean
}

export interface WorkforceAnalysis {
  violations: Violation[]
  groups: WorkforceGroupProjection[]
}

function heapPush(heap: number[], value: number): void {
  let index = heap.length
  heap.push(value)
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2)
    if (heap[parent]! <= value) break
    heap[index] = heap[parent]!
    index = parent
  }
  heap[index] = value
}

function heapPop(heap: number[]): number | undefined {
  if (heap.length === 0) return undefined
  const root = heap[0]!
  const last = heap.pop()!
  if (heap.length === 0) return root
  let index = 0
  while (true) {
    const left = index * 2 + 1
    if (left >= heap.length) break
    const right = left + 1
    const child = right < heap.length && heap[right]! < heap[left]! ? right : left
    if (heap[child]! >= last) break
    heap[index] = heap[child]!
    index = child
  }
  heap[index] = last
  return root
}

function addEvent(events: Map<number, number[]>, at: number, index: number): void {
  const list = events.get(at) ?? []
  list.push(index)
  events.set(at, list)
}

export function phaseSecondsTotal(phases: PhaseSeconds): number {
  return phases.setup + phases.startup + phases.run + phases.unallocated
}

export function validPhaseSeconds(value: PhaseSeconds | undefined): value is PhaseSeconds {
  if (!value) return false
  const values = PHASES.map(phase => value[phase])
  return values.every(number => Number.isSafeInteger(number) && number >= 0) && Number.isSafeInteger(phaseSecondsTotal(value))
}

function violation(code: Violation['code'], detail: string, target: { operationId?: string; poolId?: string; start?: number; end?: number } = {}): Violation {
  return { code, detail, ...target }
}

function addPhaseDemands(
  operation: PlanOperation,
  segments: PlanSegment[],
  committedOperationIds: ReadonlySet<string>,
  demands: Map<string, DemandInterval[]>,
  violations: Violation[],
): void {
  const needs = operation.workforcePhases ?? []
  const pools = new Set(needs.map(need => need.poolId))
  if (pools.size !== needs.length) {
    violations.push(violation('WORKFORCE_UNKNOWN', `groupes dupliqués pour ${operation.id}`, { operationId: operation.id }))
  }
  for (const need of needs) {
    for (const phase of PHASES.slice(0, 3) as WorkforceNeedPhase[]) {
      if (!Number.isSafeInteger(need[phase]) || need[phase] < 0) {
        violations.push(violation('WORKFORCE_UNKNOWN', `besoin ${phase} invalide pour ${operation.id}`, { operationId: operation.id, poolId: need.poolId }))
      }
    }
  }
  let previousPhase = -1
  const totals: PhaseSeconds = { setup: 0, startup: 0, run: 0, unallocated: 0 }
  for (const segment of segments) {
    if (!segment.phases) {
      if (needs.some(need => need.setup + need.startup + need.run > 0)) {
        violations.push(violation('WORKFORCE_UNKNOWN', `répartition de phases absente pour ${operation.id}`, {
          operationId: operation.id,
          start: segment.start,
          end: segment.end,
        }))
      }
      continue
    }
    if (!validPhaseSeconds(segment.phases) || phaseSecondsTotal(segment.phases) !== segment.end - segment.start) {
      violations.push(violation('SEGMENT_INVALIDE', `répartition de phases incohérente pour ${operation.id}`, {
        operationId: operation.id,
        start: segment.start,
        end: segment.end,
      }))
      continue
    }
    let cursor = segment.start
    for (const [index, phase] of PHASES.entries()) {
      const duration = segment.phases[phase]
      totals[phase] += duration
      if (duration === 0) continue
      if (index < previousPhase) {
        violations.push(violation('SEGMENT_INVALIDE', `ordre des phases incohérent pour ${operation.id}`, {
          operationId: operation.id,
          start: segment.start,
          end: segment.end,
        }))
      }
      previousPhase = Math.max(previousPhase, index)
      const start = cursor
      const end = cursor + duration
      cursor = end
      if (phase === 'unallocated') continue
      for (const need of needs) {
        const count = need[phase]
        if (count === 0) continue
        const list = demands.get(need.poolId) ?? []
        list.push({ start, end, count, operationId: operation.id, committed: committedOperationIds.has(operation.id) })
        demands.set(need.poolId, list)
      }
    }
  }
  if (operation.phaseDurations && segments.some(segment => segment.phases)) {
    for (const phase of PHASES) {
      if (phase === 'setup' && operation.setupKey !== undefined) continue
      if (totals[phase] !== operation.phaseDurations[phase]) {
        violations.push(violation('SEGMENT_INVALIDE', `total de phase ${phase} incohérent pour ${operation.id}`, { operationId: operation.id }))
      }
    }
  }
}

export function repartirPhasesOperation(
  operation: PlanOperation,
  segments: PlanSegment[],
  forcePhases = false,
): { ok: true; segments: PlanSegment[] } | { ok: false; reason: string } {
  if ((operation.workforcePhases?.length ?? 0) === 0) {
    const missing = operation.workforce.some(besoin => besoin.count > 0)
    if (missing || !forcePhases || !operation.phaseDurations) {
      return missing
        ? { ok: false, reason: `besoins par phase absents pour ${operation.id}` }
        : { ok: true, segments }
    }
  }
  if (segments.every(segment => segment.phases)) return { ok: true, segments }
  if (segments.some(segment => segment.phases) || !operation.phaseDurations) {
    return { ok: false, reason: `répartition de phases absente ou ambiguë pour ${operation.id}` }
  }
  const remaining = { ...operation.phaseDurations }
  const ordered = [...segments].sort((a, b) => a.start - b.start || a.end - b.end || a.slotId.localeCompare(b.slotId))
  const result: PlanSegment[] = []
  for (const segment of ordered) {
    const allocation: PhaseSeconds = { setup: 0, startup: 0, run: 0, unallocated: 0 }
    let left = segment.end - segment.start
    for (const phase of PHASES) {
      const taken = Math.min(left, remaining[phase])
      allocation[phase] = taken
      remaining[phase] -= taken
      left -= taken
    }
    if (left !== 0) return { ok: false, reason: `durée des segments incohérente pour ${operation.id}` }
    result.push({ ...segment, phases: allocation })
  }
  if (PHASES.some(phase => remaining[phase] !== 0)) {
    return { ok: false, reason: `phases non placées pour ${operation.id}` }
  }
  return { ok: true, segments: result }
}

export function analyserEffectifsPlan(
  input: PlanInput,
  committedOperationIds: ReadonlySet<string> = new Set<string>(),
): WorkforceAnalysis {
  const violations: Violation[] = []
  const demands = new Map<string, DemandInterval[]>()
  const pools = new Set(input.workforcePools.map(pool => pool.poolId))
  const segmentsByOperation = new Map<string, PlanSegment[]>()
  for (const segment of input.segments) {
    const segments = segmentsByOperation.get(segment.operationId) ?? []
    segments.push(segment)
    segmentsByOperation.set(segment.operationId, segments)
  }
  for (const segments of segmentsByOperation.values()) {
    segments.sort((a, b) => a.start - b.start || a.end - b.end || a.slotId.localeCompare(b.slotId))
  }
  for (const operation of input.operations) {
    const phaseNeeds = operation.workforcePhases ?? []
    for (const need of operation.workforce) pools.add(need.poolId)
    for (const need of phaseNeeds) pools.add(need.poolId)
    const segments = segmentsByOperation.get(operation.id) ?? []
    addPhaseDemands(operation, segments, committedOperationIds, demands, violations)
    for (const need of operation.workforce) {
      const target = { operationId: operation.id, poolId: need.poolId }
      if (!Number.isSafeInteger(need.count) || need.count < 0) {
        violations.push(violation('WORKFORCE_UNKNOWN', `besoin invalide pour ${operation.id}`, target))
        continue
      }
      if (phaseNeeds.length === 0) {
        if (need.count > 0) {
          violations.push(violation('WORKFORCE_UNKNOWN', `besoins par phase absents pour ${operation.id}`, target))
        }
        continue
      }
      const phaseNeed = phaseNeeds.find(candidate => candidate.poolId === need.poolId)
      if (!phaseNeed || phaseNeed.run !== need.count) {
        violations.push(violation('WORKFORCE_UNKNOWN', `besoin agrégé et besoins par phase incohérents pour ${operation.id}`, target))
      }
    }
  }

  const capacityByPool = new Map<string, PlanInput['workforcePools']>()
  for (const poolId of pools) {
    const windows = input.workforcePools
      .filter(pool => pool.poolId === poolId)
      .sort((a, b) => a.start - b.start || a.end - b.end)
    capacityByPool.set(poolId, windows)
    let previous: PlanInput['workforcePools'][number] | undefined
    for (const window of windows) {
      if (!Number.isSafeInteger(window.start) || !Number.isSafeInteger(window.end) || !Number.isSafeInteger(window.headcount) ||
        window.end <= window.start || window.headcount < 0) {
        violations.push(violation('WORKFORCE_UNKNOWN', `plage d’effectif invalide pour ${poolId}`, {
          poolId,
          start: window.start,
          end: window.end,
        }))
      }
      if (previous && window.start < previous.end) {
        violations.push(violation('WORKFORCE_UNKNOWN', `chevauchement ambigu des plages d’effectif pour ${poolId}`, {
          poolId,
          start: Math.max(previous.start, window.start),
          end: Math.min(previous.end, window.end),
        }))
      }
      previous = window
    }
  }

  const groups: WorkforceGroupProjection[] = []
  for (const poolId of [...pools].sort()) {
    const poolDemands = demands.get(poolId) ?? []
    const windows = capacityByPool.get(poolId) ?? []
    const points = [...new Set([
      ...poolDemands.flatMap(demand => [demand.start, demand.end]),
      ...windows.flatMap(window => [window.start, window.end]),
    ])].sort((a, b) => a - b)
    const demandStarts = new Map<number, number[]>()
    const demandEnds = new Map<number, number[]>()
    const windowStarts = new Map<number, number[]>()
    const windowEnds = new Map<number, number[]>()
    poolDemands.forEach((demand, index) => {
      addEvent(demandStarts, demand.start, index)
      addEvent(demandEnds, demand.end, index)
    })
    windows.forEach((window, index) => {
      if (window.end <= window.start) return
      addEvent(windowStarts, window.start, index)
      addEvent(windowEnds, window.end, index)
    })
    const activeDemands = new Set<number>()
    const activeWindows = new Set<number>()
    const demandHeap: number[] = []
    let demand = 0
    let committed = 0
    const intervals: WorkforceIntervalProjection[] = []
    let peak = 0
    for (let index = 0; index + 1 < points.length; index += 1) {
      const start = points[index]!
      const end = points[index + 1]!
      if (end <= start) continue
      for (const demandIndex of demandEnds.get(start) ?? []) {
        if (!activeDemands.delete(demandIndex)) continue
        const item = poolDemands[demandIndex]!
        demand -= item.count
        if (item.committed) committed -= item.count
      }
      for (const demandIndex of demandStarts.get(start) ?? []) {
        activeDemands.add(demandIndex)
        heapPush(demandHeap, demandIndex)
        const item = poolDemands[demandIndex]!
        demand += item.count
        if (item.committed) committed += item.count
      }
      for (const windowIndex of windowEnds.get(start) ?? []) activeWindows.delete(windowIndex)
      for (const windowIndex of windowStarts.get(start) ?? []) activeWindows.add(windowIndex)
      while (demandHeap.length > 0 && !activeDemands.has(demandHeap[0]!)) heapPop(demandHeap)
      if (demand === 0) continue
      const available = activeWindows.size === 1 ? windows[activeWindows.values().next().value!]!.headcount : null
      const deficit = available === null ? null : Math.max(0, demand - available)
      const operationId = demandHeap.length > 0 ? poolDemands[demandHeap[0]!]!.operationId : undefined
      if (available === null) {
        violations.push({
          code: 'WORKFORCE_UNKNOWN',
          operationId,
          poolId,
          start,
          end,
          demand,
          detail: `effectif du groupe ${poolId} inconnu ou ambigu sur [${start}, ${end}[`,
        })
      } else if (deficit! > 0) {
        violations.push({
          code: 'WORKFORCE_CAPACITY',
          operationId,
          poolId,
          start,
          end,
          demand,
          available,
          deficit: deficit!,
          detail: `besoin ${demand} > effectif ${available} pour ${poolId} sur [${start}, ${end}[`,
        })
      }
      intervals.push({
        start,
        end,
        demand,
        committed,
        available,
        deficit,
        binding: available === null || demand >= available,
      })
      peak = Math.max(peak, demand)
    }
    groups.push({ poolId, peak, intervals })
  }
  return { violations, groups }
}
