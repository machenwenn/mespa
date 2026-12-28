import type { VerificationViolation } from '@mespa/contracts'
import type { Violation } from '@mespa/domain'

export type CodeErreurCommande =
  | 'NOT_FOUND'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'VERSION_STALE'
  | 'REVISION_STALE'
  | 'PREVIEW_EXPIRED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'CONFLICT'
  | 'INVALID_CONTENT'
  | 'PRECONDITION_REQUIRED'

export interface OptionsErreurCommande {
  details?: Record<string, unknown>
  recoveryAction?: 'preview' | 'recalculate' | 'retry' | 'restore-preview' | 'create-variant'
}

export class ErreurCommandePlanning extends Error {
  readonly code: CodeErreurCommande
  readonly violations: ReadonlyArray<Violation | VerificationViolation>
  readonly details: Record<string, unknown>
  readonly recoveryAction: OptionsErreurCommande['recoveryAction']

  constructor(
    code: CodeErreurCommande,
    message: string,
    violations: ReadonlyArray<Violation | VerificationViolation> = [],
    options: OptionsErreurCommande = {},
  ) {
    super(message)
    this.name = 'ErreurCommandePlanning'
    this.code = code
    this.violations = violations
    this.details = options.details ?? {}
    this.recoveryAction = options.recoveryAction
  }
}
