// Modèle de plan pour le vérificateur indépendant et la référence déterministe (MES-008).
// Temps en secondes relatives à une origine stable (REQ-APS-004). Bornes [début, fin[.

export interface WindowSec {
  start: number
  end: number
}

export interface PlanSlot {
  id: string
  windows: WindowSec[]
  initialSetupKey?: string | null
}

export interface BesoinHumain {
  poolId: string
  count: number
}

export interface PhaseSeconds {
  setup: number
  startup: number
  run: number
  unallocated: number
}

export interface BesoinHumainPhase {
  poolId: string
  setup: number
  startup: number
  run: number
}

export interface PlanPredecessor {
  id: string
  minDelaySeconds: number
  maxDelaySeconds?: number
  completedEndSeconds?: number
}

export interface PlanOperation {
  id: string
  orderId: string
  durationSeconds: number
  interruptible: boolean
  predecessorId?: string
  predecessors?: PlanPredecessor[]
  earliestStartSeconds?: number
  minDelaySeconds: number
  slotIds: string[]
  setupKey?: string
  setupSeconds: number
  baseSetupSeconds?: number
  workforce: BesoinHumain[]
  workforcePhases?: BesoinHumainPhase[]
  phaseDurations?: PhaseSeconds
  pauseRule?: 'AUCUNE' | 'PAUSES_EXCLUES'
  started: boolean
  startedSegment?: { slotId: string; start: number; end: number; phases?: PhaseSeconds }
  referenceSegments?: PlanSegment[]
  locked?: { slotId?: string; start: number; end: number }
  dueSeconds?: number
  urgent?: boolean
  createdSeconds: number
}

export interface PlanSegment {
  operationId: string
  slotId: string
  start: number
  end: number
  phases?: PhaseSeconds
}

export interface PlageEffectif {
  poolId: string
  start: number
  end: number
  headcount: number
}

export interface ZonesStabilite {
  frozenUntilSeconds: number
  limitedUntilSeconds: number
}

export interface PlanInput {
  horizonSeconds: number
  operations: PlanOperation[]
  slots: PlanSlot[]
  segments: PlanSegment[]
  setupRules?: { fromSetupKey: string; toSetupKey: string; setupSeconds: number }[]
  workforcePools: PlageEffectif[]
  zones: ZonesStabilite
  nowSeconds: number
}

export type CodeViolation =
  | 'RESOURCE_CAPACITY'
  | 'CALENDAR_CAPACITY'
  | 'WORKFORCE_CAPACITY'
  | 'WORKFORCE_UNKNOWN'
  | 'PREDECESSOR_NOT_SCHEDULABLE'
  | 'OUTSIDE_HORIZON'
  | 'LOCK_CONFLICT'
  | 'FROZEN_WINDOW'
  | 'SETUP_CONFLICT'
  | 'NO_ELIGIBLE_RESOURCE'
  | 'UNESTIMATED_OPERATION'
  | 'SEGMENT_INVALIDE'

export interface Violation {
  code: CodeViolation
  operationId?: string
  predecessorId?: string
  slotId?: string
  poolId?: string
  start?: number
  end?: number
  demand?: number
  available?: number
  deficit?: number
  detail: string
}

export interface WorkforceIntervalProjection {
  start: number
  end: number
  demand: number
  committed: number
  available: number | null
  deficit: number | null
  binding: boolean
}

export interface WorkforceGroupProjection {
  poolId: string
  peak: number
  intervals: WorkforceIntervalProjection[]
}

export interface ResultatVerification {
  ok: boolean
  violations: Violation[]
}
