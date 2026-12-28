// Construction du cas solveur depuis la photographie d'entrée persistée (MES-012).
// La photographie SimulationInput (contrats) est projetée vers le CasSolveur de
// l'adaptateur ; les temps ISO sont convertis en secondes relatives à referenceDate.

import {
  ErreurSimulationInput,
  SimulationInput,
  consoliderPredecesseurs,
  validerSimulationInputCourante,
} from '@mespa/contracts'
import {
  calculerChargesOperations,
  ErreurCharge,
  VERSION_REGLE_CHARGE,
  type ChargeOperationResult,
} from '@mespa/domain'
import type { CasSolveur, TravailCas } from '@mespa/solver-adapter'

/** Convertit un horodatage ISO en secondes relatives à l'origine de référence. */
function secondesRelatives(iso: string, referenceMs: number): number {
  return Math.round((Date.parse(iso) - referenceMs) / 1000)
}

function utcMs(iso: string | undefined): number | undefined {
  return iso === undefined ? undefined : Date.parse(iso)
}

/**
 * Projette une photographie SimulationInput vers le cas sérialisé du solveur.
 * Seules les opérations des OF libérés (RELEASED, IN_PROGRESS) sont candidates ;
 * les opérations commencées conservent leur antériorité via `release`.
 */
export function construireCasSolveur(payload: unknown): CasSolveur {
  const resultat = SimulationInput.safeParse(payload)
  if (!resultat.success) {
    const issue = resultat.error.issues[0]
    const chemin = issue?.path.join('.') ?? ''
    if (chemin.includes('quantityReference')) {
      throw new ErreurCharge('quantity-reference-not-positive', 'quantité de référence positive exigée')
    }
    if (chemin.includes('efficiencyRatio')) {
      throw new ErreurCharge('efficiency-not-positive', 'efficience positive exigée')
    }
    throw new ErreurSimulationInput('invalid-input', `photographie APS invalide : ${resultat.error.issues.map(issue => issue.message).join(' ; ')}`)
  }
  const lisible = consoliderPredecesseurs(resultat.data)
  if (lisible.engine.chargeRule !== VERSION_REGLE_CHARGE) {
    throw new ErreurCharge(
      'charge-rule-stale',
      `règle de charge ${String(lisible.engine.chargeRule)} obsolète ; ${VERSION_REGLE_CHARGE} et un recalcul explicite sont requis`,
    )
  }
  let entree: SimulationInput
  try {
    entree = validerSimulationInputCourante(lisible)
  } catch (erreur) {
    if (erreur instanceof ErreurSimulationInput && erreur.code === 'reference-invalid' && erreur.message.includes('OF absent')) {
      throw new ErreurCharge('work-order-not-found', erreur.message)
    }
    throw erreur
  }
  const referenceMs = Date.parse(entree.referenceDate)
  const horizon = entree.horizonSeconds
  const charges = calculerChargesOperations({
    workOrders: entree.workOrders.map(of => ({ id: of.id, quantity: of.quantity, unit: of.unit })),
    operations: entree.operations.map(op => ({
      id: op.id,
      orderId: op.orderId,
      quantityReference: op.quantityReference,
      quantityReferenceUnit: op.quantityReferenceUnit,
      rawTimeSeconds: op.rawTimeSeconds,
      setupSeconds: op.phaseDurations.setup,
      startupSeconds: op.phaseDurations.startup,
      efficiencyRatio: op.efficiencyRatio,
      derivedRunSeconds: op.derivedRunSeconds,
      started: op.started,
      remainingSeconds: op.remainingSeconds,
      remainingValidatedAtUtcMs: utcMs(op.remainingValidatedAt),
      progress: op.progress
        ? {
            conformingQuantity: op.progress.conformingQuantity,
            completedPhases: op.progress.completedPhases,
            validatedRemainingSeconds: op.progress.validatedRemainingSeconds,
            validatedAtUtcMs: utcMs(op.progress.validatedAt),
            occupied: op.progress.occupied,
            occupancyCertain: op.progress.occupancyCertain,
            workStartedAtUtcMs: utcMs(op.progress.workStartedAt),
            openWindows: op.progress.openWindows?.map(window => ({
              startUtcMs: Date.parse(window.from),
              endUtcMs: Date.parse(window.to),
            })),
          }
        : undefined,
    })),
    unitConversions: entree.quantityConversions,
    referenceDateUtcMs: referenceMs,
  })
  const chargeParOperation = new Map<string, ChargeOperationResult>(
    charges.map(charge => [charge.operationId, charge]),
  )

  const slots = entree.resources.flatMap(r => r.slots)
  const selectedOrderIds = new Set(entree.workOrders.filter(order => order.selected !== false).map(order => order.id))
  const operations = entree.operations
    .filter(operation => selectedOrderIds.has(operation.orderId) && !operation.completedAt)
    .sort((a, b) => a.id.localeCompare(b.id))
  const jobs: TravailCas[] = operations.flatMap(op => {
    const charge = chargeParOperation.get(op.id)!
    if (charge.remainingSeconds === 0) return []
    const release = secondesRelatives(op.earliestStart, referenceMs)
    const due = op.deadline ? secondesRelatives(op.deadline, referenceMs) : null
    const order = entree.workOrders.find(candidate => candidate.id === op.orderId)!
    const urgencyHypothesis = [...entree.parameters.hypotheses].reverse().find(hypothesis =>
      hypothesis.kind === 'urgency' && hypothesis.workOrderId === op.orderId,
    )
    const baseUrgencyActive = order.urgency?.declared === true &&
      (!order.urgency.validUntil || Date.parse(order.urgency.validUntil) > referenceMs)
    return [
      {
        id: op.id,
        duration: charge.remainingSeconds,
        release: Math.max(0, release),
        due,
        weight: urgencyHypothesis?.weight ?? (baseUrgencyActive ? order.urgency?.weight ?? 1 : 1),
        workers: op.workforceNeeds.reduce((s, w) => s + w.run, 0) || undefined,
      },
    ]
  })

  const pool = entree.workforcePools[0]
  const workforce =
    pool && pool.windows.length > 0
      ? {
          pool: pool.code,
          capacity: Math.max(...pool.windows.map(w => w.headcount)),
        }
      : undefined

  return {
    caseId: entree.inputId,
    unit: 'second',
    horizon,
    machineCount: Math.max(1, slots.length),
    workforce,
    jobs,
    expected: {
      chargeRuleVersion: VERSION_REGLE_CHARGE,
      snapshotVersion: entree.snapshotVersion,
      sourceRevision: entree.sourceRevision,
      hypotheses: entree.parameters.hypotheses,
      diagnostics: entree.diagnostics,
      operations: charges.map(charge => ({
        operationId: charge.operationId,
        orderId: charge.orderId,
        totalSeconds: charge.totalSeconds,
        setupSeconds: charge.setupSeconds,
        startupSeconds: charge.startupSeconds,
        runSeconds: charge.runSeconds,
        remainingSeconds: charge.remainingSeconds,
        origin: charge.origin,
        reservationConservee: charge.reservationConservee,
        ruleVersion: charge.ruleVersion,
      })),
    },
  }
}
