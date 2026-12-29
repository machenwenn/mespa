import {
  ObjectiveContribution,
  OrderExplanation,
  StabilityExplanation,
  empreinteMetierSimulation,
  type SimulationInput,
} from '@mespa/contracts'

import { segmentsResultatScenario, type ReferenceComparaisonScenario } from './comparaison.js'
import { calculerIndicateurs, type IndicateursComparaison } from './indicateurs.js'
import type { PhaseSeconds, PlanOperation, PlanSegment, ZonesStabilite } from './plan.js'
import { ZONES_INITIALES } from './zones.js'
import { buildOriginalContext, operationPlanOperation } from './verification-shared.js'

export interface ContexteScenario {
  operations: PlanOperation[]
  zones: ZonesStabilite
  secondesOuvertesParSlot: Map<string, number | null>
  referenceMs: number
  horizonSeconds: number
}

export interface SegmentScenarioIso {
  operationId: string
  slotId: string
  startAt: string
  endAt: string
  phases?: PhaseSeconds
}

export interface RaisonScenario {
  code: string
  detail: string
  params?: Record<string, string | number | boolean>
}

export interface EtatOperationScenario {
  operationId: string
  orderId: string
  placed: boolean
  slotId?: string
  firstStart?: number
  realEnd?: number
  setupSeconds: number
  durationSeconds: number
  phases: PhaseSeconds
}

export interface ResultatScenarioLisible {
  segments: PlanSegment[]
  operationStates: EtatOperationScenario[]
  unplaced: { operationId: string; reasons: RaisonScenario[] }[]
  orderExplanations: OrderExplanation[]
  objective: ObjectiveContribution[]
  stability: StabilityExplanation[]
  unsupportedConstraints: string[]
  timing: { wallTimeSec: number; solveTimeSec: number }
  indicators: Record<string, number>
  complete: boolean
  engageable: boolean
  verified: boolean
  verificationScope: string
  levelReached: number | null
  bound: number | null
  optimalityGap: number | null
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function phases(value: unknown): PhaseSeconds | null {
  const candidate = record(value)
  if (!candidate || ['setup', 'startup', 'run', 'unallocated'].some(key => !Number.isSafeInteger(candidate[key]))) return null
  return {
    setup: candidate.setup as number,
    startup: candidate.startup as number,
    run: candidate.run as number,
    unallocated: candidate.unallocated as number,
  }
}

function selectionScenario(input: SimulationInput): string[] {
  return [...(input.selection ?? input.workOrders.filter(order => order.selected !== false).map(order => order.id))].sort()
}

export function referenceScenario(input: SimulationInput): ReferenceComparaisonScenario {
  return {
    sectionId: input.sections[0]?.id ?? '',
    referenceDate: input.referenceDate,
    horizonSeconds: input.horizonSeconds,
    selection: selectionScenario(input),
    planVersionId: input.sourceRevision?.planVersionId ?? null,
    businessFingerprint: empreinteMetierSimulation(input),
  }
}

export function contexteScenario(input: SimulationInput): ContexteScenario {
  const context = buildOriginalContext(input)
  const sectionId = input.sections[0]?.id
  const selected = new Set(selectionScenario(input))
  const operations = [...context.operations.values()]
    .filter(operation => operation.selected && selected.has(operation.order.id) && operation.order.sectionId === sectionId)
    .map(operation => operationPlanOperation(operation, context.referenceMs))
  const slotIds = new Set(input.resources.filter(resource => resource.sectionId === sectionId).flatMap(resource => resource.slots.map(slot => slot.id)))
  const secondesOuvertesParSlot = new Map<string, number | null>()
  for (const [slotId, slot] of context.slots) {
    if (!slotIds.has(slotId)) continue
    secondesOuvertesParSlot.set(slotId, slot.windows.reduce((total, window) => total + Math.max(0, window.end - window.start), 0))
  }
  return {
    operations,
    zones: input.sections[0]?.zones ?? ZONES_INITIALES,
    secondesOuvertesParSlot,
    referenceMs: context.referenceMs,
    horizonSeconds: input.horizonSeconds,
  }
}

export function segmentsActifsScenario(input: SimulationInput): PlanSegment[] {
  const context = contexteScenario(input)
  const operationIds = new Set(context.operations.map(operation => operation.id))
  return (input.activeSegments ?? []).filter(segment => operationIds.has(segment.operationId)).map(segment => ({
    operationId: segment.operationId,
    slotId: segment.slotId,
    start: (Date.parse(segment.startAt) - context.referenceMs) / 1000,
    end: (Date.parse(segment.endAt) - context.referenceMs) / 1000,
    phases: segment.phases,
  }))
}

export function segmentsScenarioIso(input: SimulationInput, segments: PlanSegment[]): SegmentScenarioIso[] {
  const referenceMs = Date.parse(input.referenceDate)
  return segments.map(segment => ({
    operationId: segment.operationId,
    slotId: segment.slotId,
    startAt: new Date(referenceMs + segment.start * 1000).toISOString(),
    endAt: new Date(referenceMs + segment.end * 1000).toISOString(),
    phases: segment.phases,
  }))
}

export function calculerIndicateursScenario(
  input: SimulationInput,
  segments: PlanSegment[],
  segmentsReference?: PlanSegment[],
): IndicateursComparaison {
  const context = contexteScenario(input)
  return calculerIndicateurs({
    operations: context.operations,
    segments,
    segmentsReference,
    fenetre: { debut: 0, fin: context.horizonSeconds },
    maintenantSeconds: 0,
    zones: context.zones,
    secondesOuvertesParSlot: context.secondesOuvertesParSlot,
  })
}

export function lireResultatScenario(payload: unknown): ResultatScenarioLisible | null {
  const value = record(payload)
  if (!value) return null
  const segments = segmentsResultatScenario(value)
  if (!segments || !Array.isArray(value.operationStates) || !Array.isArray(value.unplaced) ||
    !Array.isArray(value.orderExplanations) || !Array.isArray(value.objective) || !Array.isArray(value.stability) ||
    !Array.isArray(value.unsupportedConstraints) || typeof value.complete !== 'boolean' ||
    typeof value.engageable !== 'boolean' || typeof value.verified !== 'boolean' ||
    typeof value.verificationScope !== 'string') return null
  const operationStates: EtatOperationScenario[] = []
  for (const entry of value.operationStates) {
    const state = record(entry)
    const phaseValues = phases(state?.phases)
    if (!state || typeof state.operationId !== 'string' || typeof state.orderId !== 'string' ||
      typeof state.placed !== 'boolean' || !Number.isSafeInteger(state.setupSeconds) ||
      !Number.isSafeInteger(state.durationSeconds) || !phaseValues) return null
    operationStates.push({
      operationId: state.operationId,
      orderId: state.orderId,
      placed: state.placed,
      slotId: typeof state.slotId === 'string' ? state.slotId : undefined,
      firstStart: optionalNumber(state.firstStart) ?? undefined,
      realEnd: optionalNumber(state.realEnd) ?? undefined,
      setupSeconds: state.setupSeconds as number,
      durationSeconds: state.durationSeconds as number,
      phases: phaseValues,
    })
  }
  const unplaced: ResultatScenarioLisible['unplaced'] = []
  for (const entry of value.unplaced) {
    const candidate = record(entry)
    if (!candidate || typeof candidate.operationId !== 'string' || !Array.isArray(candidate.reasons) || candidate.reasons.length === 0) return null
    const reasons: RaisonScenario[] = []
    for (const entryReason of candidate.reasons) {
      const reason = record(entryReason)
      if (!reason || typeof reason.code !== 'string' || typeof reason.detail !== 'string') return null
      reasons.push({ code: reason.code, detail: reason.detail, params: record(reason.params) as RaisonScenario['params'] })
    }
    unplaced.push({ operationId: candidate.operationId, reasons })
  }
  const orderExplanations: OrderExplanation[] = []
  for (const entry of value.orderExplanations) {
    const candidate = record(entry)
    if (!candidate || typeof candidate.id !== 'string') return null
    const { id, ...rest } = candidate
    const parsed = OrderExplanation.safeParse({ ...rest, orderId: id })
    if (!parsed.success) return null
    orderExplanations.push(parsed.data)
  }
  const objective: ObjectiveContribution[] = []
  for (const entry of value.objective) {
    const parsed = ObjectiveContribution.safeParse(entry)
    if (!parsed.success) return null
    objective.push(parsed.data)
  }
  const stability: StabilityExplanation[] = []
  for (const entry of value.stability) {
    const parsed = StabilityExplanation.safeParse(entry)
    if (!parsed.success) return null
    stability.push(parsed.data)
  }
  if (value.unsupportedConstraints.some(constraint => typeof constraint !== 'string')) return null
  const timing = record(value.timing)
  const wallTimeSec = optionalNumber(timing?.wallTimeSec)
  const solveTimeSec = optionalNumber(timing?.solveTimeSec)
  if (wallTimeSec === null || solveTimeSec === null) return null
  const rawIndicators = record(value.indicators)
  if (!rawIndicators || Object.values(rawIndicators).some(indicator => typeof indicator !== 'number' || !Number.isFinite(indicator))) return null
  return {
    segments,
    operationStates,
    unplaced,
    orderExplanations,
    objective,
    stability,
    unsupportedConstraints: value.unsupportedConstraints as string[],
    timing: { wallTimeSec, solveTimeSec },
    indicators: rawIndicators as Record<string, number>,
    complete: value.complete,
    engageable: value.engageable,
    verified: value.verified,
    verificationScope: value.verificationScope,
    levelReached: optionalNumber(value.levelReached),
    bound: optionalNumber(value.bound),
    optimalityGap: optionalNumber(value.optimalityGap),
  }
}
