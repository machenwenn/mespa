// Entrées et sorties communes du calcul APS (REQ-APS-001 à 008).
// Photographie cohérente, versionnée et immuable en entrée ; résultat vérifié en sortie.

import { z } from 'zod'

import { CorrelationId, DurationSeconds, IsoTimestamp, SchemaVersion, Timezone, Uuid } from './common.js'
import { ReasonCode, SIMULATION_CYCLES, SolverStatus } from './codes.js'

/** Version d'un moteur, modèle ou profil embarquée dans la preuve de reproductibilité. */
export const EngineVersion = z.strictObject({
  solver: z.string().min(1),
  model: z.string().min(1),
  profile: z.string().min(1),
  chargeRule: z.string().min(1).optional(),
})

export const Hypothesis = z.strictObject({
  id: Uuid,
  kind: z.enum(['breakdown', 'urgency', 'overtime', 'subcontracting', 'other']),
  label: z.string().min(1).max(200),
  detail: z.string().min(1).max(1000),
  resourceId: Uuid.optional(),
  workOrderId: Uuid.optional(),
  startAt: IsoTimestamp.optional(),
  endAt: IsoTimestamp.optional(),
  weight: z.number().positive().max(100).optional(),
  validUntil: IsoTimestamp.optional(),
})

/** Paramètres et hypothèses d'un scénario ; une variante référence son parent. */
export const SimulationParameters = z.strictObject({
  seed: z.int().nonnegative().max(2_147_483_647),
  threads: z.int().min(1).max(64),
  timeBudgetSeconds: z.int().positive().max(3600),
  objective: z.strictObject({
    levels: z.array(
      z.strictObject({
        name: z.enum(['incompleteOrders', 'weightedTardiness', 'limitedMoves', 'setupCost', 'makespan']),
        weight: z.number().positive(),
      }),
    ),
  }),
  hypotheses: z.array(Hypothesis).default([]),
  parentSimulationId: Uuid.optional(),
})

/** Critère de priorité métier, réordonnable par profil de section (REQ-APS-003). */
export const PriorityCriterion = z.strictObject({
  rank: z.int().min(1).max(6),
  code: z.enum(['started', 'locked', 'urgency', 'latenessRisk', 'dueDate', 'seniority']),
  weight: z.number().nonnegative().default(0),
})

export const SectionInput = z.strictObject({
  id: Uuid,
  code: z.string().min(1),
  profileId: Uuid,
  profileVersion: z.int().positive(),
  priorities: z.array(PriorityCriterion),
  zones: z.strictObject({
    frozenUntilSeconds: z.int().nonnegative(),
    limitedUntilSeconds: z.int().nonnegative(),
  }).optional(),
})

/** Référence externe d'un OF : source, numéro, séquence facultative (REQ-OF-001). */
export const ExternalRef = z.strictObject({
  source: z.string().min(1),
  number: z.string().min(1),
  sequence: z.string().min(1).optional(),
  observedAt: IsoTimestamp,
})

export const WorkOrderInput = z.strictObject({
  id: Uuid,
  sectionId: Uuid,
  externalRef: ExternalRef.optional(),
  state: z.enum(['DRAFT', 'RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CLOSED', 'ARCHIVED', 'IMPORTED']),
  quantity: z.number().positive(),
  unit: z.string().min(1),
  dueDate: IsoTimestamp.optional(),
  urgency: z
    .strictObject({ declared: z.boolean(), motive: z.string().min(1).optional(), authorId: Uuid.optional(), validUntil: IsoTimestamp.optional(), weight: z.number().positive().max(100).optional() })
    .optional(),
  createdAt: IsoTimestamp,
  selected: z.boolean().optional(),
  snapshotId: Uuid.optional(),
  routingId: Uuid.optional(),
  routingVersion: z.int().positive().optional(),
  releasedAt: IsoTimestamp.optional(),
})

export const OperationPredecessor = z.strictObject({
  operationId: Uuid,
  minDelaySeconds: DurationSeconds.default(0),
  maxDelaySeconds: z.int().positive().optional(),
  completedAt: IsoTimestamp.optional(),
})

/** Durées par phase d'une opération, en secondes (réglage, démarrage, marche). */
export const PhaseDurations = z.strictObject({
  setup: DurationSeconds,
  startup: DurationSeconds,
  run: DurationSeconds,
})

export const AllocatedPhaseSeconds = PhaseDurations.extend({
  unallocated: DurationSeconds,
})

export const QuantityConversion = z.strictObject({
  fromUnit: z.string().min(1),
  toUnit: z.string().min(1),
  factor: z.number().positive(),
})

export const OperationProgress = z.strictObject({
  conformingQuantity: z.number().nonnegative().optional(),
  completedPhases: z.array(z.enum(['setup', 'startup', 'run'])).optional(),
  validatedRemainingSeconds: z.int().nonnegative().optional(),
  validatedAt: IsoTimestamp.optional(),
  occupied: z.boolean().optional(),
  occupancyCertain: z.boolean().optional(),
  workStartedAt: IsoTimestamp.optional(),
  openWindows: z.array(z.strictObject({ from: IsoTimestamp, to: IsoTimestamp })).optional(),
})

export const WorkforceNeed = z.strictObject({
  poolId: Uuid,
  setup: z.int().nonnegative(),
  startup: z.int().nonnegative(),
  run: z.int().nonnegative(),
})

export const OperationInput = z.strictObject({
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
  predecessors: z.array(OperationPredecessor).default([]),
  minDelaySeconds: DurationSeconds.default(0),
  maxDelaySeconds: z.int().positive().optional(),
  pauseRule: z.enum(['AUCUNE', 'PAUSES_EXCLUES']).optional(),
  completedAt: IsoTimestamp.optional(),
  eligibleSlotIds: z.array(Uuid).min(1),
  workforceNeeds: z.array(WorkforceNeed),
  started: z.boolean().default(false),
  remainingSeconds: z.int().nonnegative().optional(),
  calculatedRemainingSeconds: z.int().nonnegative().optional(),
  remainingValidatedAt: IsoTimestamp.optional(),
  progress: OperationProgress.optional(),
})

export const ResourceSlot = z.strictObject({
  id: Uuid,
  label: z.string().min(1),
  windows: z.array(z.strictObject({ from: IsoTimestamp, to: IsoTimestamp })).optional(),
  initialSetupKey: z.string().min(1).nullable().optional(),
})

export const ResourceInput = z.strictObject({
  id: Uuid,
  sectionId: Uuid,
  code: z.string().min(1),
  slots: z.array(ResourceSlot).min(1),
})

/** Plage d'une équipe : effectif entier disponible entre deux changements (REQ-HUM-001). */
export const StaffingWindow = z.strictObject({
  from: IsoTimestamp,
  to: IsoTimestamp,
  headcount: z.int().nonnegative(),
})

export const WorkforcePoolInput = z.strictObject({
  id: Uuid,
  sectionId: Uuid,
  code: z.string().min(1),
  windows: z.array(StaffingWindow),
})

/** Quarts d'un cycle ; horaires locaux résolus dans le fuseau du site. */
export const Shift = z.strictObject({
  id: Uuid,
  daysOfWeek: z.array(z.int().min(1).max(7)).min(1),
  startLocal: z.string().regex(/^\d{2}:\d{2}$/),
  endLocal: z.string().regex(/^\d{2}:\d{2}$/),
})

export const Cycle = z.strictObject({
  id: Uuid,
  label: z.string().min(1),
  shifts: z.array(Shift).min(1),
})

export const CalendarAssignment = z.strictObject({
  id: Uuid,
  calendarId: Uuid,
  resourceId: Uuid.optional(),
  poolId: Uuid.optional(),
  cycleId: Uuid,
  from: IsoTimestamp,
  to: IsoTimestamp,
})

export const CalendarException = z.strictObject({
  id: Uuid,
  kind: z.enum(['closure', 'maintenance']),
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
  label: z.string().min(1),
})

export const CalendarInput = z.strictObject({
  id: Uuid,
  siteId: Uuid,
  label: z.string().min(1),
  assignments: z.array(CalendarAssignment),
  cycles: z.array(Cycle),
  exceptions: z.array(CalendarException),
})

/** Verrou manuel : auteur, horodatage, motif, périmètre et version (REQ-GANTT-004). */
export const LockInput = z.strictObject({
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
export const PlanSegment = z.strictObject({
  operationId: Uuid,
  orderId: Uuid.optional(),
  sectionId: Uuid.optional(),
  slotId: Uuid,
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
  phases: AllocatedPhaseSeconds.optional(),
})

export const PlanVersionInput = z.strictObject({
  id: Uuid,
  version: z.int().nonnegative(),
  segments: z.array(PlanSegment),
})

export const SetupRuleInput = z.strictObject({
  id: Uuid,
  sectionId: Uuid,
  fromSetupKey: z.string().min(1),
  toSetupKey: z.string().min(1),
  setupSeconds: DurationSeconds,
})

export const ExternalCommitmentInput = z.strictObject({
  sectionId: Uuid,
  operationId: Uuid,
  orderId: Uuid,
  slotId: Uuid.optional(),
  resourceId: Uuid.optional(),
  poolIds: z.array(Uuid),
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
  durationSeconds: z.int().positive().optional(),
  workforceNeeds: z.array(WorkforceNeed).optional(),
  phases: AllocatedPhaseSeconds.optional(),
  setupKey: z.string().min(1).optional(),
  setupSeconds: z.int().nonnegative().optional(),
  interruptible: z.boolean().optional(),
  pauseRule: z.enum(['AUCUNE', 'PAUSES_EXCLUES']).optional(),
  eligibleSlotIds: z.array(Uuid).optional(),
  started: z.boolean().optional(),
  createdAt: IsoTimestamp.optional(),
  windows: z.array(z.strictObject({ from: IsoTimestamp, to: IsoTimestamp })).optional(),
})

export const ExternalBoundInput = z.strictObject({
  id: Uuid,
  operationId: Uuid,
  predecessorOperationId: Uuid.optional(),
  source: z.string().min(1),
  minDelaySeconds: DurationSeconds,
  maxDelaySeconds: z.int().positive().optional(),
  completedAt: IsoTimestamp.optional(),
})

export const SnapshotDiagnostic = z.strictObject({
  code: z.string().min(1),
  orderId: Uuid.optional(),
  operationId: Uuid.optional(),
  detail: z.string().min(1),
})

export const SourceRevision = z.strictObject({
  planVersion: z.int().nonnegative(),
  planVersionId: Uuid.nullable(),
})

export const ScenarioDifference = z.strictObject({
  path: z.string().min(1),
  before: z.unknown().optional(),
  after: z.unknown().optional(),
})

export const ScenarioDiff = z.strictObject({
  baseBusinessFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  changes: z.array(ScenarioDifference),
})

export type ScenarioDiff = z.infer<typeof ScenarioDiff>

/** Photographie d'entrée du calcul APS, immuable et empreintée. */
export const SimulationInput = z.strictObject({
  schemaVersion: SchemaVersion,
  snapshotVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  inputId: Uuid,
  correlationId: CorrelationId,
  referenceDate: IsoTimestamp,
  timezone: Timezone,
  horizonSeconds: z.int().positive(),
  sourceRevision: SourceRevision.optional(),
  selection: z.array(Uuid).optional(),
  sections: z.array(SectionInput).min(1),
  workOrders: z.array(WorkOrderInput),
  operations: z.array(OperationInput),
  quantityConversions: z.array(QuantityConversion).optional(),
  resources: z.array(ResourceInput),
  calendars: z.array(CalendarInput),
  workforcePools: z.array(WorkforcePoolInput),
  locks: z.array(LockInput),
  planVersions: z.array(PlanVersionInput),
  activeSegments: z.array(PlanSegment).optional(),
  externalCommitments: z.array(ExternalCommitmentInput).optional(),
  externalBounds: z.array(ExternalBoundInput).optional(),
  setupRules: z.array(SetupRuleInput).optional(),
  diagnostics: z.array(SnapshotDiagnostic).optional(),
  scenarioDiff: ScenarioDiff.optional(),
  parameters: SimulationParameters,
  engine: EngineVersion,
})

export type SimulationInput = z.infer<typeof SimulationInput>

/** Segment proposé par une simulation ; un seul slot par segment, sans chevauchement. */
export const ProposedSegment = z.strictObject({
  operationId: Uuid,
  slotId: Uuid,
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
  phases: AllocatedPhaseSeconds.optional(),
})

/** Raison stable attachée à une opération, avec clé de traduction (REQ-APS-007). */
export const Reason = z.strictObject({
  code: ReasonCode,
  detail: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
})

/** Indicateurs de production d'une simulation (REQ-APS-009). */
export const Indicators = z.strictObject({
  incompleteOrders: z.int().nonnegative(),
  weightedTardinessSeconds: z.number().nonnegative(),
  maxTardinessSeconds: z.number().nonnegative(),
  lateUrgentOrders: z.int().nonnegative(),
  movedOperations: z.int().nonnegative(),
  absoluteShiftSeconds: z.number().nonnegative(),
  setupCount: z.int().nonnegative(),
  setupSeconds: z.number().nonnegative(),
  peakHeadcount: z.int().nonnegative(),
  peakHeadcountByGroup: z.record(z.string(), z.int().nonnegative()).optional(),
  elapsedSeconds: z.number().nonnegative(),
  optimalityGap: z.number().nonnegative().optional(),
})

/** Contribution de chaque niveau de l'objectif lexicographique. */
export const ObjectiveContribution = z.strictObject({
  name: z.string().min(1),
  weight: z.number().positive(),
  value: z.number(),
})

export const WorkforceIntervalExplanation = z.strictObject({
  start: z.int().nonnegative(),
  end: z.int().positive(),
  demand: z.int().nonnegative(),
  committed: z.int().nonnegative(),
  available: z.int().nonnegative().nullable(),
  deficit: z.int().nonnegative().nullable(),
  binding: z.boolean(),
})

export const WorkforceGroupExplanation = z.strictObject({
  poolId: Uuid,
  peak: z.int().nonnegative(),
  intervals: z.array(WorkforceIntervalExplanation),
})

/** Sortie d'une simulation : statuts prouvés, explications et indicateurs. */
export const SimulationOutput = z.strictObject({
  schemaVersion: SchemaVersion,
  simulationId: Uuid,
  jobId: Uuid,
  inputId: Uuid,
  correlationId: CorrelationId,
  cycle: z.enum(SIMULATION_CYCLES),
  solverStatus: SolverStatus,
  segments: z.array(ProposedSegment),
  unplaced: z.array(z.strictObject({ operationId: Uuid, reasons: z.array(Reason).min(1) })),
  workforce: z.array(WorkforceGroupExplanation).optional(),
  indicators: Indicators,
  objective: z.array(ObjectiveContribution),
  bound: z.number().optional(),
  optimalityGap: z.number().optional(),
  engine: EngineVersion,
  createdAt: IsoTimestamp,
})

export type SimulationOutput = z.infer<typeof SimulationOutput>
