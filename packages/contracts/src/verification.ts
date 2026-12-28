import { z } from 'zod'

import { CorrelationId, IsoTimestamp, SchemaVersion, Uuid } from './common.js'
import { SolverStatus } from './codes.js'

export const VERIFICATION_CODES = [
  'INPUT_INVALID',
  'RESULT_STRUCTURE',
  'RESULT_IDENTITY_MISMATCH',
  'ALGORITHM_VERSION_MISMATCH',
  'PROFILE_MISMATCH',
  'SEGMENT_DUPLICATE',
  'RESULT_TRUNCATED',
  'OPERATION_STATE_MISMATCH',
  'UNPLACED_REASON_MISSING',
  'RESERVATION_MISMATCH',
  'PHASE_DURATION_MISMATCH',
  'NON_INTEGER_TIME',
  'NEGATIVE_DURATION',
  'INTERLEAVING',
  'INDICATOR_MISMATCH',
  'OBJECTIVE_MISMATCH',
  'SOLVER_STATUS_UNKNOWN',
  'SOLVER_STATUS_INFEASIBLE',
  'OPTIMALITY_PROOF_MISMATCH',
  'COMPLETENESS_MISMATCH',
  'CONTROLLER_VERSION_STALE',
  'FINGERPRINT_MISMATCH',
  'PROOF_MISMATCH',
  'UNSUPPORTED_CONSTRAINT',
  'WORKFORCE_PROJECTION_MISMATCH',
  'STABILITY_MISMATCH',
  'UNESTIMATED_OPERATION',
  'NO_ELIGIBLE_RESOURCE',
  'RESOURCE_CAPACITY',
  'CALENDAR_CAPACITY',
  'WORKFORCE_CAPACITY',
  'WORKFORCE_UNKNOWN',
  'PREDECESSOR_NOT_SCHEDULABLE',
  'OUTSIDE_HORIZON',
  'LOCK_CONFLICT',
  'FROZEN_WINDOW',
  'SETUP_CONFLICT',
  'SEGMENT_INVALIDE',
] as const

export const VerificationCode = z.enum(VERIFICATION_CODES)
export type VerificationCode = z.infer<typeof VerificationCode>

export const VerificationViolation = z.strictObject({
  code: VerificationCode,
  entity: z.enum(['input', 'result', 'operation', 'order', 'slot', 'workforcePool', 'lock', 'segment', 'objective', 'indicator', 'profile']),
  entityId: z.string().min(1),
  operationId: Uuid.optional(),
  orderId: Uuid.optional(),
  slotId: Uuid.optional(),
  poolId: Uuid.optional(),
  interval: z.strictObject({ start: z.int(), end: z.int() }).optional(),
  expected: z.unknown().optional(),
  observed: z.unknown().optional(),
  detail: z.string().min(1),
})

export const SolutionVerification = z.strictObject({
  schemaVersion: SchemaVersion,
  controllerVersion: z.string().min(1),
  decision: z.enum(['ACCEPTED', 'REJECTED']),
  physicalValid: z.boolean(),
  complete: z.boolean(),
  solverStatus: SolverStatus,
  optimalityDeclared: z.boolean(),
  optimalityCertified: z.literal(false),
  engagementCandidate: z.boolean(),
  checkedAt: IsoTimestamp,
  inputFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  resultFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  correlationId: CorrelationId,
  violations: z.array(VerificationViolation),
})

export type VerificationViolation = z.infer<typeof VerificationViolation>
export type SolutionVerification = z.infer<typeof SolutionVerification>
