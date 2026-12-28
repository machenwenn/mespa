import {
  canonicalize,
  SolutionVerification,
  validerSimulationInputCourante,
  type SimulationInput,
  type SolverStatus,
  type VerificationViolation,
} from '@mespa/contracts'

import { verifyPriorityAndIndicators } from './verification-indicators.js'
import { verifyStructureAndPhysical } from './verification-physical.js'
import type { AddViolation, RawReason, RawResult, RawSegment, RawState } from './verification-shared.js'
import {
  finalizeVerification,
  isRecord,
  parseSegment,
  parseState,
  SOLUTION_CONTROLLER_VERSION,
  STATUSES,
  buildOriginalContext,
} from './verification-shared.js'

export { SOLUTION_CONTROLLER_VERSION, solutionResultFingerprint } from './verification-shared.js'

export interface VerificationExecution {
  timeBudgetSeconds?: number
}

export function verifyOriginalSolution(args: {
  input: SimulationInput
  result: unknown
  checkedAt: Date
  execution?: VerificationExecution
}): SolutionVerification {
  const violations: VerificationViolation[] = []
  const add: AddViolation = (code, entity, entityId, detail, target = {}) => {
    violations.push({ code, entity, entityId, detail, ...target })
  }
  let input: SimulationInput
  let context: ReturnType<typeof buildOriginalContext>
  try {
    input = validerSimulationInputCourante(args.input)
    context = buildOriginalContext(input)
  } catch (error) {
    return finalizeVerification({
      input: args.input,
      result: args.result,
      checkedAt: args.checkedAt,
      status: 'UNKNOWN',
      complete: false,
      violations: [{
        code: 'INPUT_INVALID',
        entity: 'input',
        entityId: args.input.inputId,
        detail: error instanceof Error ? error.message : 'photographie invalide',
      }],
    })
  }
  if (!isRecord(args.result)) {
    return finalizeVerification({
      input,
      result: args.result,
      checkedAt: args.checkedAt,
      status: 'UNKNOWN',
      complete: false,
      violations: [{ code: 'RESULT_STRUCTURE', entity: 'result', entityId: input.inputId, detail: 'résultat brut non objet' }],
    })
  }
  const value = args.result
  const status = STATUSES.includes(value.status as SolverStatus) ? value.status as SolverStatus : 'UNKNOWN'
  if (value.format !== 'mespa-industrial-v1' || value.caseId !== input.inputId) {
    add('RESULT_IDENTITY_MISMATCH', 'result', String(value.caseId ?? ''), 'format ou rattachement au calcul invalide', {
      expected: { format: 'mespa-industrial-v1', caseId: input.inputId },
      observed: { format: value.format, caseId: value.caseId },
    })
  }
  if (!STATUSES.includes(value.status as SolverStatus)) {
    add('RESULT_STRUCTURE', 'result', input.inputId, 'statut solveur inconnu', { observed: value.status })
  }
  if (value.status === 'UNKNOWN') add('SOLVER_STATUS_UNKNOWN', 'result', input.inputId, 'statut UNKNOWN interdit pour toute application', { observed: value.verified })
  if (value.status === 'INFEASIBLE') add('SOLVER_STATUS_INFEASIBLE', 'result', input.inputId, 'aucune solution candidate sur statut INFEASIBLE')
  for (const key of ['complete', 'engageable', 'verified'] as const) {
    if (typeof value[key] !== 'boolean') add('RESULT_STRUCTURE', 'result', key, `indicateur ${key} booléen requis`, { observed: value[key] })
  }
  if (value.verified !== true) {
    add('PROOF_MISMATCH', 'result', input.inputId, 'preuve du solveur absente ou refusée', { expected: true, observed: value.verified })
  }
  if (!['supported-constraints', 'original-snapshot'].includes(String(value.verificationScope))) {
    add('RESULT_STRUCTURE', 'result', input.inputId, 'portée de vérification inconnue', { observed: value.verificationScope })
  }
  for (const key of ['segments', 'reservations', 'operationStates', 'unplaced', 'workforce', 'objective', 'orderExplanations', 'stability'] as const) {
    if (!Array.isArray(value[key])) add('RESULT_TRUNCATED', 'result', key, `tableau ${key} absent`)
  }
  if (!isRecord(value.indicators) || !isRecord(value.parameters)) {
    add('RESULT_STRUCTURE', 'result', input.inputId, 'indicateurs ou paramètres absents')
  }
  const segments = Array.isArray(value.segments)
    ? value.segments.map((segment, index) => parseSegment(segment, 'segments', index, input.horizonSeconds, add)).filter((segment): segment is RawSegment => segment !== undefined)
    : []
  const reservations = Array.isArray(value.reservations)
    ? value.reservations.map((segment, index) => parseSegment(segment, 'reservations', index, input.horizonSeconds, add)).filter((segment): segment is RawSegment => segment !== undefined)
    : []
  const states = new Map<string, RawState>()
  if (Array.isArray(value.operationStates)) {
    value.operationStates.forEach((state, index) => {
      const parsed = parseState(state, index, add)
      if (!parsed) return
      if (states.has(parsed.operationId)) {
        add('OPERATION_STATE_MISMATCH', 'operation', parsed.operationId, 'état dupliqué', { operationId: parsed.operationId, orderId: parsed.orderId })
        return
      }
      states.set(parsed.operationId, parsed)
    })
  }
  const unplaced = new Map<string, RawReason[]>()
  if (Array.isArray(value.unplaced)) {
    value.unplaced.forEach((entry, index) => {
      if (!isRecord(entry) || typeof entry.operationId !== 'string') {
        add('RESULT_STRUCTURE', 'operation', `unplaced[${index}]`, 'opération non placée invalide')
        return
      }
      if (unplaced.has(entry.operationId)) {
        add('OPERATION_STATE_MISMATCH', 'operation', entry.operationId, 'entrée unplaced dupliquée', { operationId: entry.operationId })
        return
      }
      if (!Array.isArray(entry.reasons) || entry.reasons.length === 0) {
        add('UNPLACED_REASON_MISSING', 'operation', entry.operationId, 'aucun motif de non-placement', { operationId: entry.operationId })
        unplaced.set(entry.operationId, [])
        return
      }
      const reasons = entry.reasons.flatMap(reason => {
        if (!isRecord(reason) || typeof reason.code !== 'string' || typeof reason.detail !== 'string') {
          add('UNPLACED_REASON_MISSING', 'operation', entry.operationId as string, 'motif invalide', { operationId: entry.operationId as string })
          return []
        }
        if (reason.params !== undefined && (
          !isRecord(reason.params) ||
          Object.values(reason.params).some(value => !['string', 'number', 'boolean'].includes(typeof value))
        )) {
          add('UNPLACED_REASON_MISSING', 'operation', entry.operationId as string, 'paramètres du motif invalides', {
            operationId: entry.operationId as string,
            observed: reason.params,
          })
          return []
        }
        return [{
          code: reason.code,
          detail: reason.detail,
          ...(reason.params === undefined ? {} : { params: reason.params as Record<string, string | number | boolean> }),
        }]
      })
      unplaced.set(entry.operationId, reasons)
    })
  }
  const raw: RawResult = { value, status, segments, reservations, states, unplaced }
  const parameters = isRecord(value.parameters) ? value.parameters : {}
  const expectedParameters = {
    seed: input.parameters.seed,
    threads: input.parameters.threads,
    timeLimitSec: args.execution?.timeBudgetSeconds ?? input.parameters.timeBudgetSeconds,
    model: 'mespa-industrial-v1',
    allowPartial: true,
  }
  for (const [key, expected] of Object.entries(expectedParameters)) {
    if (parameters[key] !== expected) {
      add('ALGORITHM_VERSION_MISMATCH', 'result', key, `paramètre d’algorithme ${key} altéré`, { expected, observed: parameters[key] })
    }
  }
  const profile = isRecord(parameters.profile) ? parameters.profile : undefined
  if (!profile || canonicalize(profile.engine) !== canonicalize(input.engine)) {
    add('ALGORITHM_VERSION_MISMATCH', 'profile', input.engine.profile, 'version du moteur absente ou altérée', {
      expected: input.engine,
      observed: profile?.engine,
    })
  }
  if (!profile || canonicalize(profile.sections) !== canonicalize(input.sections) || canonicalize(profile.sourceRevision) !== canonicalize(input.sourceRevision)) {
    add('PROFILE_MISMATCH', 'profile', input.sections[0]!.profileId, 'profil ou révision source altéré', {
      expected: { sections: input.sections, sourceRevision: input.sourceRevision },
      observed: profile ? { sections: profile.sections, sourceRevision: profile.sourceRevision } : null,
    })
  }
  const physical = verifyStructureAndPhysical(context, raw, add)
  const indicators = verifyPriorityAndIndicators(context, raw, add)
  const unsupported = violations.some(violation => violation.code === 'UNSUPPORTED_CONSTRAINT')
  const computedComplete = physical.complete && indicators.complete && !unsupported
  if (value.complete !== computedComplete) {
    add('COMPLETENESS_MISMATCH', 'result', input.inputId, 'indicateur de complétude recalculé différemment', {
      expected: computedComplete,
      observed: value.complete,
    })
  }
  const expectedKind = !['OPTIMAL', 'FEASIBLE'].includes(status)
    ? status === 'INFEASIBLE' ? 'INFEASIBLE' : 'UNKNOWN'
    : computedComplete ? 'COMPLETE' : 'PARTIAL'
  if (value.solutionKind !== expectedKind) {
    add('COMPLETENESS_MISMATCH', 'result', input.inputId, 'solutionKind recalculé différemment', { expected: expectedKind, observed: value.solutionKind })
  }
  return finalizeVerification({ input, result: args.result, checkedAt: args.checkedAt, status, complete: computedComplete, violations })
}

export function verifyPersistedSolution(args: {
  input: SimulationInput
  result: unknown
  checkedAt: Date
}): SolutionVerification {
  const parameters = isRecord(args.result) && isRecord(args.result.parameters) ? args.result.parameters : undefined
  const execution = parameters && typeof parameters.timeLimitSec === 'number' && parameters.timeLimitSec > 0
    ? { timeBudgetSeconds: parameters.timeLimitSec }
    : undefined
  const current = verifyOriginalSolution({ ...args, execution })
  const additional: VerificationViolation[] = []
  if (!isRecord(args.result) || args.result.verificationScope !== 'original-snapshot') {
    additional.push({
      code: 'PROOF_MISMATCH',
      entity: 'result',
      entityId: args.input.inputId,
      detail: 'la preuve persistée doit couvrir la photographie originale',
      expected: 'original-snapshot',
      observed: isRecord(args.result) ? args.result.verificationScope : undefined,
    })
  }
  if (!isRecord(args.result) || !isRecord(args.result.verification)) {
    additional.push({
      code: 'PROOF_MISMATCH',
      entity: 'result',
      entityId: args.input.inputId,
      detail: 'preuve de vérification persistée absente',
    })
  } else {
    const persisted = args.result.verification
    const parsed = SolutionVerification.safeParse(persisted)
    if (!parsed.success) {
      additional.push({
        code: 'PROOF_MISMATCH',
        entity: 'result',
        entityId: args.input.inputId,
        detail: 'contrat de preuve persistée invalide',
        expected: 'SolutionVerification',
        observed: 'contrat invalide',
      })
    }
    if (persisted.controllerVersion !== SOLUTION_CONTROLLER_VERSION) {
      additional.push({
        code: 'CONTROLLER_VERSION_STALE',
        entity: 'result',
        entityId: args.input.inputId,
        detail: 'une nouvelle vérification avec le contrôleur courant est requise',
        expected: SOLUTION_CONTROLLER_VERSION,
        observed: persisted.controllerVersion,
      })
    }
    if (persisted.inputFingerprint !== current.inputFingerprint || persisted.resultFingerprint !== current.resultFingerprint) {
      additional.push({
        code: 'FINGERPRINT_MISMATCH',
        entity: 'result',
        entityId: args.input.inputId,
        detail: 'empreintes de la preuve différentes de l’entrée ou du résultat exact',
        expected: { inputFingerprint: current.inputFingerprint, resultFingerprint: current.resultFingerprint },
        observed: { inputFingerprint: persisted.inputFingerprint, resultFingerprint: persisted.resultFingerprint },
      })
    }
    const comparable = (verification: SolutionVerification) => ({
      schemaVersion: verification.schemaVersion,
      controllerVersion: verification.controllerVersion,
      decision: verification.decision,
      physicalValid: verification.physicalValid,
      complete: verification.complete,
      solverStatus: verification.solverStatus,
      optimalityDeclared: verification.optimalityDeclared,
      optimalityCertified: verification.optimalityCertified,
      engagementCandidate: verification.engagementCandidate,
      inputFingerprint: verification.inputFingerprint,
      resultFingerprint: verification.resultFingerprint,
      correlationId: verification.correlationId,
      violations: verification.violations,
    })
    if (canonicalize(comparable(persisted as SolutionVerification)) !== canonicalize(comparable(current))) {
      additional.push({
        code: 'PROOF_MISMATCH',
        entity: 'result',
        entityId: args.input.inputId,
        detail: 'décision persistée différente du nouveau contrôle',
      })
    }
  }
  return finalizeVerification({
    input: args.input,
    result: args.result,
    checkedAt: args.checkedAt,
    status: current.solverStatus,
    complete: current.complete,
    violations: [...current.violations, ...additional],
  })
}
