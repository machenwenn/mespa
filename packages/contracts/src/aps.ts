// Entrées et sorties communes du calcul APS (REQ-APS-001 à 008).
// Photographie cohérente, versionnée et immuable en entrée ; résultat vérifié en sortie.

import { z } from 'zod'

import { CorrelationId, DurationSeconds, IsoTimestamp, SchemaVersion, Uuid } from './common.js'
import { ReasonCode, SIMULATION_CYCLES, SolverStatus } from './codes.js'

/** Version d'un moteur, modèle ou profil embarquée dans la preuve de reproductibilité. */
export const EngineVersion = z.object({
  solver: z.string().min(1),
  model: z.string().min(1),
  profile: z.string().min(1),
  chargeRule: z.string().min(1).optional(),
})

export const Hypothesis = z.object({
  id: Uuid,
  kind: z.enum(['breakdown', 'urgency', 'overtime', 'subcontracting', 'other']),
  label: z.string().min(1),
  detail: z.string().min(1),
})

/** Paramètres et hypothèses d'un scénario ; une variante référence son parent. */
export const SimulationParameters = z.object({
  seed: z.int().nonnegative(),
  threads: z.int().min(1).max(64),
  timeBudgetSeconds: z.int().positive(),
  objective: z.object({
    levels: z.array(
      z.object({
        name: z.enum(['incompleteOrders', 'weightedTardiness', 'limitedMoves', 'setupCost', 'makespan']),
        weight: z.number().positive(),
      }),
    ),
  }),
  hypotheses: z.array(Hypothesis).default([]),
  parentSimulationId: Uuid.optional(),
})

/** Critère de priorité métier, réordonnable par profil de section (REQ-APS-003). */
export const PriorityCriterion = z.object({
  rank: z.int().min(1).max(6),
  code: z.enum(['started', 'locked', 'urgency', 'latenessRisk', 'dueDate', 'seniority']),
  weight: z.number().nonnegative().default(0),
})

export const SectionInput = z.object({
  id: Uuid,
  code: z.string().min(1),
  profileId: Uuid,
  profileVersion: z.int().positive(),
  priorities: z.array(PriorityCriterion),
})

/** Référence externe d'un OF : source, numéro, séquence facultative (REQ-OF-001). */
export const ExternalRef = z.object({
  source: z.string().min(1),
  number: z.string().min(1),
  sequence: z.string().min(1).optional(),
  observedAt: IsoTimestamp,
})

export const WorkOrderInput = z.object({
  id: Uuid,
  sectionId: Uuid,
  externalRef: ExternalRef.optional(),
  state: z.enum(['DRAFT', 'RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CLOSED', 'ARCHIVED', 'IMPORTED']),
  quantity: z.number().positive(),
  unit: z.string().min(1),
  dueDate: IsoTimestamp.optional(),
  urgency: z
    .object({ declared: z.boolean(), motive: z.string().min(1).optional(), authorId: Uuid.optional(), validUntil: IsoTimestamp.optional() })
    .optional(),
  createdAt: IsoTimestamp,
})

/** Durées par phase d'une opération, en secondes (réglage, démarrage, marche). */
export const PhaseDurations = z.object({
  setup: DurationSeconds,
  startup: DurationSeconds,
  run: DurationSeconds,
})

export const QuantityConversion = z.object({
  fromUnit: z.string().min(1),
  toUnit: z.string().min(1),
  factor: z.number().positive(),
})

export const OperationProgress = z.object({
  conformingQuantity: z.number().nonnegative().optional(),
  completedPhases: z.array(z.enum(['setup', 'startup', 'run'])).optional(),
  validatedRemainingSeconds: z.int().nonnegative().optional(),
  validatedAt: IsoTimestamp.optional(),
  occupied: z.boolean().optional(),
  occupancyCertain: z.boolean().optional(),
  workStartedAt: IsoTimestamp.optional(),
  openWindows: z.array(z.object({ from: IsoTimestamp, to: IsoTimestamp })).optional(),
})

export const WorkforceNeed = z.object({
  poolId: Uuid,
  setup: z.int().nonnegative(),
  startup: z.int().nonnegative(),
  run: z.int().nonnegative(),
})

export const OperationInput = z.object({
  id: Uuid,
  orderId: Uuid,
  label: z.string().min(1),
  phaseDurations: PhaseDurations,
  quantityReference: z.number().positive(),
  quantityReferenceUnit: z.string().min(1).optional(),
  rawTimeSeconds: z.int().positive(),
  efficiencyRatio: z.number().positive(),
  derivedRunSeconds: DurationSeconds.optional(),
  interruptible: z.boolean(),
  setupKey: z.string().min(1).optional(),
  earliestStart: IsoTimestamp,
  deadline: IsoTimestamp.optional(),
  predecessorId: Uuid.optional(),
  minDelaySeconds: DurationSeconds.default(0),
  maxDelaySeconds: z.int().positive().optional(),
  eligibleSlotIds: z.array(Uuid).min(1),
  workforceNeeds: z.array(WorkforceNeed),
  started: z.boolean().default(false),
  remainingSeconds: z.int().nonnegative().optional(),
  remainingValidatedAt: IsoTimestamp.optional(),
  progress: OperationProgress.optional(),
})

export const ResourceSlot = z.object({
  id: Uuid,
  label: z.string().min(1),
})

export const ResourceInput = z.object({
  id: Uuid,
  sectionId: Uuid,
  code: z.string().min(1),
  slots: z.array(ResourceSlot).min(1),
})

/** Plage d'une équipe : effectif entier disponible entre deux changements (REQ-HUM-001). */
export const StaffingWindow = z.object({
  from: IsoTimestamp,
  to: IsoTimestamp,
  headcount: z.int().nonnegative(),
})

export const WorkforcePoolInput = z.object({
  id: Uuid,
  sectionId: Uuid,
  code: z.string().min(1),
  windows: z.array(StaffingWindow),
})

/** Quarts d'un cycle ; horaires locaux résolus dans le fuseau du site. */
export const Shift = z.object({
  id: Uuid,
  daysOfWeek: z.array(z.int().min(1).max(7)).min(1),
  startLocal: z.string().regex(/^\d{2}:\d{2}$/),
  endLocal: z.string().regex(/^\d{2}:\d{2}$/),
})

export const Cycle = z.object({
  id: Uuid,
  label: z.string().min(1),
  shifts: z.array(Shift).min(1),
})

export const CalendarAssignment = z.object({
  id: Uuid,
  calendarId: Uuid,
  resourceId: Uuid.optional(),
  poolId: Uuid.optional(),
  cycleId: Uuid,
  from: IsoTimestamp,
  to: IsoTimestamp,
})

export const CalendarException = z.object({
  id: Uuid,
  kind: z.enum(['closure', 'maintenance']),
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
  label: z.string().min(1),
})

export const CalendarInput = z.object({
  id: Uuid,
  siteId: Uuid,
  label: z.string().min(1),
  assignments: z.array(CalendarAssignment),
  cycles: z.array(Cycle),
  exceptions: z.array(CalendarException),
})

/** Verrou manuel : auteur, horodatage, motif, périmètre et version (REQ-GANTT-004). */
export const LockInput = z.object({
  id: Uuid,
  operationId: Uuid,
  slotId: Uuid.optional(),
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
  reason: z.string().min(1),
  authorId: Uuid,
  createdAt: IsoTimestamp,
  planVersion: z.int().nonnegative(),
})

/** Segment d'une version de plan conservée. */
export const PlanSegment = z.object({
  operationId: Uuid,
  slotId: Uuid,
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
})

export const PlanVersionInput = z.object({
  id: Uuid,
  version: z.int().nonnegative(),
  segments: z.array(PlanSegment),
})

/** Photographie d'entrée du calcul APS, immuable et empreintée. */
export const SimulationInput = z.object({
  schemaVersion: SchemaVersion,
  inputId: Uuid,
  correlationId: CorrelationId,
  referenceDate: IsoTimestamp,
  timezone: z.string().min(1),
  horizonSeconds: z.int().positive(),
  sections: z.array(SectionInput).min(1),
  workOrders: z.array(WorkOrderInput),
  operations: z.array(OperationInput),
  quantityConversions: z.array(QuantityConversion).optional(),
  resources: z.array(ResourceInput),
  calendars: z.array(CalendarInput),
  workforcePools: z.array(WorkforcePoolInput),
  locks: z.array(LockInput),
  planVersions: z.array(PlanVersionInput),
  parameters: SimulationParameters,
  engine: EngineVersion,
})

export type SimulationInput = z.infer<typeof SimulationInput>

/** Segment proposé par une simulation ; un seul slot par segment, sans chevauchement. */
export const ProposedSegment = z.object({
  operationId: Uuid,
  slotId: Uuid,
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
})

/** Raison stable attachée à une opération, avec clé de traduction (REQ-APS-007). */
export const Reason = z.object({
  code: ReasonCode,
  detail: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
})

/** Indicateurs de production d'une simulation (REQ-APS-009). */
export const Indicators = z.object({
  incompleteOrders: z.int().nonnegative(),
  weightedTardinessSeconds: z.number().nonnegative(),
  maxTardinessSeconds: z.number().nonnegative(),
  lateUrgentOrders: z.int().nonnegative(),
  movedOperations: z.int().nonnegative(),
  absoluteShiftSeconds: z.number().nonnegative(),
  setupCount: z.int().nonnegative(),
  setupSeconds: z.number().nonnegative(),
  peakHeadcount: z.int().nonnegative(),
  elapsedSeconds: z.number().nonnegative(),
  optimalityGap: z.number().nonnegative().optional(),
})

/** Contribution de chaque niveau de l'objectif lexicographique. */
export const ObjectiveContribution = z.object({
  name: z.string().min(1),
  weight: z.number().positive(),
  value: z.number(),
})

/** Sortie d'une simulation : statuts prouvés, explications et indicateurs. */
export const SimulationOutput = z.object({
  schemaVersion: SchemaVersion,
  simulationId: Uuid,
  jobId: Uuid,
  inputId: Uuid,
  correlationId: CorrelationId,
  cycle: z.enum(SIMULATION_CYCLES),
  solverStatus: SolverStatus,
  segments: z.array(ProposedSegment),
  unplaced: z.array(z.object({ operationId: Uuid, reasons: z.array(Reason).min(1) })),
  indicators: Indicators,
  objective: z.array(ObjectiveContribution),
  bound: z.number().optional(),
  optimalityGap: z.number().optional(),
  engine: EngineVersion,
  createdAt: IsoTimestamp,
})

export type SimulationOutput = z.infer<typeof SimulationOutput>
