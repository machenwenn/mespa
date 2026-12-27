// Codes stables de raison et d'erreur du domaine APS (REQ-APS-007).
// Chaque code possède une clé de traduction côté interface.

import { z } from 'zod'

/** Codes de raison pour une opération placée ou non placée. */
export const REASON_CODES = [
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
  'LATE',
  'OBJECTIVE_TRADEOFF',
  'TIME_LIMIT',
] as const

export const ReasonCode = z.enum(REASON_CODES)

export type ReasonCode = z.infer<typeof ReasonCode>

/** États du solveur : preuve d'optimalité, faisabilité, infaisabilité démontrée ou indéterminé. */
export const SOLVER_STATUSES = ['OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN'] as const

export const SolverStatus = z.enum(SOLVER_STATUSES)

export type SolverStatus = z.infer<typeof SolverStatus>

/** Cycle de vie d'un job distinct du statut solveur (REQ-APS-006). */
export const JOB_STATES = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const

export const JobState = z.enum(JOB_STATES)

/** Cycle de vie d'une simulation : aucun calcul ne modifie les engagements. */
export const SIMULATION_CYCLES = ['DRAFT', 'APPLIED', 'DISCARDED', 'STALE'] as const

export const SimulationCycle = z.enum(SIMULATION_CYCLES)

/** Codes d'erreur applicatifs servis en problem+json, hors statuts solveur. */
export const ERROR_CODES = [
  'INPUT_REJECTED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'VERSION_STALE',
  'INVALID_CONTENT',
  'PRECONDITION_REQUIRED',
  'IDEMPOTENCY_CONFLICT',
] as const

export const ErrorCode = z.enum(ERROR_CODES)

export type ErrorCode = z.infer<typeof ErrorCode>
