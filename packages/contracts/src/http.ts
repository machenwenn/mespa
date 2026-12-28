// Schémas HTTP du contrat REST `/api/v1` (docs/specs/api.md).
// Le corps est strict : toute propriété inconnue est refusée (Zod refuse par défaut
// uniquement si .strict() est posé ; on pose .strict() sur chaque schéma de commande).

import { z } from 'zod'

import { CorrelationId, IdempotencyKey, IsoTimestamp, PageQuery, SchemaVersion, Uuid } from './common.js'
import { AllocatedPhaseSeconds, OrderExplanation, SchedulingProfileDefinition, SimulationOutput } from './aps.js'
import { JOB_STATES, SIMULATION_CYCLES } from './codes.js'

/** En-têtes communs exigés sur les commandes. */
export const CommandHeaders = z.object({
  ifMatch: z.string().min(1).optional(),
  idempotencyKey: IdempotencyKey,
})

export const CreateWorkOrder = z.strictObject({
  schemaVersion: SchemaVersion,
  sectionId: Uuid,
  externalRef: z
    .strictObject({
      source: z.string().min(1),
      number: z.string().min(1),
      sequence: z.string().min(1).optional(),
    })
    .optional(),
  quantity: z.number().positive(),
  unit: z.string().min(1),
  dueDate: IsoTimestamp.optional(),
})

export const ReleaseWorkOrder = z.strictObject({
  schemaVersion: SchemaVersion,
  gammeRevision: z.string().min(1),
})

/** Translation stricte : seul un nouvel instant de début est accepté (REQ-GANTT-003). */
export const MoveOperation = z.strictObject({
  schemaVersion: SchemaVersion,
  startAt: IsoTimestamp,
  lock: z.boolean().default(false),
  reason: z.string().min(1),
})

export const CreateLock = z.strictObject({
  schemaVersion: SchemaVersion,
  operationId: Uuid,
  slotId: Uuid.optional(),
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
  reason: z.string().min(1),
})

const HypothesisLabel = {
  label: z.string().trim().min(1).max(200),
  detail: z.string().trim().min(1).max(1000),
}

export const CreateSimulationHypothesis = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('breakdown'),
    ...HypothesisLabel,
    resourceId: Uuid,
    startAt: IsoTimestamp,
    endAt: IsoTimestamp,
  }),
  z.strictObject({
    kind: z.literal('urgency'),
    ...HypothesisLabel,
    workOrderId: Uuid,
    weight: z.int().positive().max(100),
    validUntil: IsoTimestamp.optional(),
  }),
  z.strictObject({
    kind: z.literal('overtime'),
    ...HypothesisLabel,
    resourceId: Uuid,
    startAt: IsoTimestamp,
    endAt: IsoTimestamp,
  }),
])

export const CreateSimulation = z.strictObject({
  schemaVersion: SchemaVersion,
  sectionId: Uuid,
  horizonSeconds: z.int().min(60).max(90 * 24 * 3600),
  workOrderIds: z.array(Uuid).min(1).max(1000).refine(ids => new Set(ids).size === ids.length, 'OF dupliqués').optional(),
  profileId: Uuid,
  label: z.string().trim().max(200).default(''),
  parameters: z.strictObject({
    seed: z.int().nonnegative().max(2_147_483_647),
    threads: z.int().min(1).max(64).default(1),
    timeBudgetSeconds: z.int().min(1).max(3600),
    deterministicTimeBudget: z.number().positive().max(3600).optional(),
  }),
  hypotheses: z.array(CreateSimulationHypothesis).max(20).default([]),
  parentSimulationId: Uuid.optional(),
})

export const SimulationPreview = z.strictObject({
  schemaVersion: SchemaVersion,
  workOrderIds: z.array(Uuid).min(1).max(1000).refine(ids => new Set(ids).size === ids.length, 'OF dupliqués'),
})

export const SimulationApply = z.strictObject({
  schemaVersion: SchemaVersion,
  workOrderIds: z.array(Uuid).min(1).max(1000).refine(ids => new Set(ids).size === ids.length, 'OF dupliqués'),
  previewToken: z.string().min(1),
  reason: z.string().min(1),
})

export const RestorePreview = z.strictObject({
  schemaVersion: SchemaVersion,
  reason: z.string().trim().min(1).max(1000),
})

export const RestoreApply = z.strictObject({
  schemaVersion: SchemaVersion,
  previewToken: z.string().min(1),
  reason: z.string().trim().min(1).max(1000),
})

export const PublishProfile = z.strictObject({
  schemaVersion: SchemaVersion,
  baseProfileId: Uuid,
  reason: z.string().trim().min(1).max(1000),
  profile: SchedulingProfileDefinition,
})

export const PreviewProfile = z.strictObject({
  schemaVersion: SchemaVersion,
  profileId: Uuid.optional(),
  profile: SchedulingProfileDefinition.optional(),
  workOrderIds: z.array(Uuid).length(2),
  referenceDate: IsoTimestamp.optional(),
  horizonSeconds: z.int().min(60).max(90 * 24 * 3600).optional(),
}).refine(command => (command.profileId === undefined) !== (command.profile === undefined), 'un profil persisté ou candidat est requis')

export const SchedulingProfileView = z.strictObject({
  id: Uuid,
  sectionId: Uuid,
  code: z.string().min(1),
  version: z.int().positive(),
  priorities: z.array(z.strictObject({
    rank: z.int().min(1).max(6),
    code: z.enum(['started', 'locked', 'urgency', 'latenessRisk', 'dueDate', 'seniority']),
    weight: z.number().nonnegative(),
    enabled: z.boolean().optional(),
  })),
  objective: z.strictObject({ levels: z.array(z.strictObject({
    name: z.enum(['incompleteOrders', 'weightedTardiness', 'limitedMoves', 'setupCost', 'makespan']),
    weight: z.number().positive(),
  })).max(5) }),
  zones: z.strictObject({
    frozenUntilSeconds: z.int().nonnegative(),
    limitedUntilSeconds: z.int().nonnegative(),
  }),
  parentProfileId: Uuid.nullable(),
  publishedBy: Uuid.nullable(),
  publishedAt: IsoTimestamp.nullable(),
  createdAt: IsoTimestamp,
})

export const ProfilePreviewView = z.strictObject({
  schemaVersion: SchemaVersion,
  sectionId: Uuid,
  profileId: Uuid.nullable(),
  profileVersion: z.int().positive().nullable(),
  referenceDate: IsoTimestamp,
  orders: z.array(OrderExplanation).length(2),
  firstOrderId: Uuid,
  secondOrderId: Uuid,
  departingCriteria: z.array(z.string().min(1)),
})

export const ProfileListResponse = z.strictObject({
  schemaVersion: SchemaVersion,
  sectionId: Uuid,
  profiles: z.array(SchedulingProfileView),
  correlationId: CorrelationId,
})

export const PublishProfileResponse = SchedulingProfileView.extend({
  correlationId: CorrelationId,
  rejoue: z.boolean(),
})

export const ProfilePreviewResponse = ProfilePreviewView.extend({
  correlationId: CorrelationId,
})

/** Réponse 202 d'une création de simulation : identifiants et URL de suivi. */
export const SimulationAccepted = z.strictObject({
  schemaVersion: SchemaVersion,
  simulationId: Uuid,
  jobId: Uuid,
  inputId: Uuid.optional(),
  revision: z.string().min(1).optional(),
  correlationId: CorrelationId,
  statusUrl: z.string().min(1),
})

export const JobView = z.strictObject({
  schemaVersion: SchemaVersion,
  jobId: Uuid,
  state: z.enum(JOB_STATES),
  progress: z.number().min(0).max(1),
  correlationId: CorrelationId,
  updatedAt: IsoTimestamp,
})

export const SimulationView = SimulationOutput.extend({
  cycle: z.enum(SIMULATION_CYCLES),
})

export const SegmentView = z.strictObject({
  operationId: Uuid,
  slotId: Uuid,
  startAt: IsoTimestamp,
  endAt: IsoTimestamp,
  phases: AllocatedPhaseSeconds.optional(),
})

export const DifferenceOperationView = z.strictObject({
  operationId: Uuid,
  orderId: Uuid,
  before: z.array(SegmentView),
  after: z.array(SegmentView),
})

export const IndicateursComparisonView = z.strictObject({
  ofIncomplets: z.int().nonnegative(),
  retardCumuleSeconds: z.int().nonnegative(),
  retardMaxSeconds: z.int().nonnegative(),
  ofUrgentsEnRetard: z.int().nonnegative(),
  operationsDeplacees: z.int().nonnegative(),
  decalageAbsoluSeconds: z.int().nonnegative(),
  chargeParSlot: z.record(z.string(), z.int().nonnegative()),
  picEffectifParGroupe: z.record(z.string(), z.int().nonnegative()),
})

export const SimulationPreviewResponse = z.strictObject({
  schemaVersion: SchemaVersion,
  previewToken: z.string().min(1),
  workOrderIds: z.array(Uuid).min(1),
  planVersion: z.int().nonnegative(),
  expectedVersion: z.int().nonnegative(),
  expiresAt: IsoTimestamp,
  modifications: z.int().nonnegative(),
  differences: z.array(DifferenceOperationView),
  exclusions: z.array(z.strictObject({ workOrderId: Uuid, reason: z.string().min(1) })),
  segments: z.array(SegmentView),
  indicators: z.strictObject({
    before: IndicateursComparisonView,
    after: IndicateursComparisonView,
    delta: z.strictObject({
      ofIncomplets: z.int(),
      retardCumuleSeconds: z.int(),
      retardMaxSeconds: z.int(),
      ofUrgentsEnRetard: z.int(),
      operationsDeplacees: z.int(),
      decalageAbsoluSeconds: z.int(),
    }),
  }),
  neighborEffects: z.array(z.strictObject({
    kind: z.enum(['CAPACITY', 'PREDECESSOR', 'WORKFORCE', 'SETUP']),
    operationId: Uuid,
    orderId: Uuid,
    slotId: Uuid.optional(),
    poolId: Uuid.optional(),
    detail: z.string().min(1),
  })),
  correlationId: CorrelationId,
})

export const SimulationApplyResponse = z.strictObject({
  schemaVersion: SchemaVersion,
  planVersion: z.int().nonnegative(),
  appliedWorkOrderIds: z.array(Uuid),
  remainingWorkOrderIds: z.array(Uuid),
  variantRequired: z.boolean(),
  correlationId: CorrelationId,
  rejoue: z.boolean(),
})

export const RestorePreviewResponse = z.strictObject({
  schemaVersion: SchemaVersion,
  previewToken: z.string().min(1),
  targetVersion: z.int().nonnegative(),
  expectedVersion: z.int().nonnegative(),
  expiresAt: IsoTimestamp,
  modifications: z.int().nonnegative(),
  differences: z.array(DifferenceOperationView),
  segments: z.array(SegmentView),
  correlationId: CorrelationId,
})

export const RestoreApplyResponse = z.strictObject({
  schemaVersion: SchemaVersion,
  planVersion: z.int().nonnegative(),
  restoredFromVersion: z.int().nonnegative(),
  correlationId: CorrelationId,
  rejoue: z.boolean(),
})

/** Réponse d'une commande de déplacement : nouvelle version, segments et corrélation. */
export const MoveResult = z.strictObject({
  schemaVersion: SchemaVersion,
  planVersion: z.int().nonnegative(),
  segments: z.array(SegmentView),
  correlationId: CorrelationId,
})

/** Projection fenêtrée d'un plan avec ETag, curseur, version et horodatage. */
export const PlanOperationProjection = z.strictObject({
  operationId: Uuid,
  orderId: Uuid,
  code: z.string().min(1),
  position: z.int().positive(),
  orderState: z.string().min(1),
  operationState: z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED']),
  durationSeconds: z.int().positive(),
  remainingSeconds: z.int().nonnegative(),
  placed: z.boolean(),
  interruptible: z.boolean(),
  pauseRule: z.enum(['AUCUNE', 'PAUSES_EXCLUES']),
  slotIds: z.array(Uuid),
  predecessors: z.array(z.strictObject({
    operationId: Uuid,
    delaySeconds: z.int().nonnegative(),
    completedAt: IsoTimestamp.nullable(),
  })),
  earliestStartSeconds: z.number().optional(),
})

export const PlanProjection = z.strictObject({
  schemaVersion: SchemaVersion,
  sectionId: Uuid,
  version: z.int().nonnegative(),
  etag: z.string().min(1),
  generatedAt: IsoTimestamp,
  segments: z.array(
    z.strictObject({
      operationId: Uuid,
      orderId: Uuid.nullable(),
      slotId: Uuid,
      startAt: IsoTimestamp,
      endAt: IsoTimestamp,
      phases: AllocatedPhaseSeconds.optional(),
    }),
  ),
  operations: z.array(PlanOperationProjection).default([]),
  unplaced: z.array(z.strictObject({
    operationId: Uuid,
    orderId: Uuid,
    reasons: z.array(z.strictObject({ code: z.string().min(1), detail: z.string().min(1) })),
  })).default([]),
  diagnostics: z.array(z.strictObject({
    code: z.string().min(1),
    orderId: Uuid,
    operationId: Uuid.optional(),
    stepCode: z.string().optional(),
    detail: z.string().min(1),
  })).default([]),
  totalRemainingSeconds: z.int().nonnegative().default(0),
  nextCursor: z.string().min(1).optional(),
})

export const PlanQuery = PageQuery

export const EventsQuery = z.strictObject({
  lastEventId: z.string().min(1).optional(),
})

/** Événement SSE : identifiant durable ordonné, type et version de contrat (REQ-SSE-001). */
export const SseEvent = z.strictObject({
  id: z.string().min(1),
  event: z.enum(['plan.committed', 'lock.changed', 'simulation.stale', 'job.progress', 'job.finished']),
  schemaVersion: SchemaVersion,
  data: z.record(z.string(), z.unknown()),
})

export const VersionSummary = z.strictObject({
  id: Uuid,
  version: z.int().nonnegative(),
  parentVersion: z.int().nonnegative().optional(),
  source: z.enum(['manual', 'aps']),
  actorId: Uuid,
  at: IsoTimestamp,
  motive: z.string().min(1),
})

export type CreateWorkOrder = z.infer<typeof CreateWorkOrder>
export type MoveOperation = z.infer<typeof MoveOperation>
export type CreateSimulation = z.infer<typeof CreateSimulation>
export type PublishProfile = z.infer<typeof PublishProfile>
export type PreviewProfile = z.infer<typeof PreviewProfile>
export type SchedulingProfileView = z.infer<typeof SchedulingProfileView>
export type ProfilePreviewView = z.infer<typeof ProfilePreviewView>
export type ProfileListResponse = z.infer<typeof ProfileListResponse>
export type PublishProfileResponse = z.infer<typeof PublishProfileResponse>
export type ProfilePreviewResponse = z.infer<typeof ProfilePreviewResponse>
export type SimulationApply = z.infer<typeof SimulationApply>
export type SimulationPreviewResponse = z.infer<typeof SimulationPreviewResponse>
export type SimulationApplyResponse = z.infer<typeof SimulationApplyResponse>
export type RestorePreviewResponse = z.infer<typeof RestorePreviewResponse>
export type RestoreApplyResponse = z.infer<typeof RestoreApplyResponse>
export type SimulationAccepted = z.infer<typeof SimulationAccepted>
export type PlanProjection = z.infer<typeof PlanProjection>
export type PlanOperationProjection = z.infer<typeof PlanOperationProjection>
export type MoveResult = z.infer<typeof MoveResult>
export type SseEvent = z.infer<typeof SseEvent>
