// Avancement et sous-traitance simplifiée (REQ-PROG-001, cas PRO-01).
// Priorité au reste à faire validé, puis à la quantité restante avec phases réalisées déduites,
// sinon travail consommé sur plages ouvertes, pauses exclues.

import { travailConsommeSurPlages, type Window } from './calendrier.js'
import {
  calculerChargeDetaillee,
  ErreurCharge,
  type ChargeDetail,
  type ChargeInput,
  type ConversionUnite,
  type OrigineCharge,
} from './charge.js'

export type PhaseRealisee = 'setup' | 'startup' | 'run'

export interface SaisieAvancement {
  quantiteConforme: number
  resteAFaireValide?: number
  horodatageUtcMs: number
}

export interface ContexteAvancement {
  chargeTotaleSecondes: number
  quantiteCommande: number
  quantiteDejaRealisee: number
  phasesRealisees: string[]
  plagesOuvertes: Window[]
  debutTravailUtcMs: number
  chargeInput?: ChargeInput
  detailCharge?: ChargeDetail
  utiliserQuantiteRestante?: boolean
  occupationIncertaine?: boolean
}

export interface ResultatResteAFaire {
  secondes: number
  origine: Exclude<OrigineCharge, 'charge-calculee'>
  reservationConservee?: boolean
}

function verifierPhases(phases: string[]): void {
  if (phases.some(phase => !['setup', 'startup', 'run'].includes(phase))) {
    throw new ErreurCharge('invalid-completed-phase', `phase réalisée inconnue : ${phases.join(', ')}`)
  }
  if (new Set(phases).size !== phases.length) {
    throw new ErreurCharge('invalid-completed-phase', 'phase réalisée déclarée en double')
  }
}

export function resteAFaire(ctx: ContexteAvancement, saisie: SaisieAvancement): ResultatResteAFaire {
  if (!Number.isFinite(saisie.horodatageUtcMs)) {
    throw new ErreurCharge('invalid-progress-timestamp', 'horodatage d’avancement invalide')
  }
  if (!Number.isFinite(ctx.chargeTotaleSecondes) || !Number.isSafeInteger(ctx.chargeTotaleSecondes) || ctx.chargeTotaleSecondes < 0) {
    throw new ErreurCharge('numeric-overflow', 'charge totale entière positive ou nulle exigée')
  }
  if (!Number.isFinite(saisie.quantiteConforme) || saisie.quantiteConforme < 0) {
    throw new ErreurCharge('non-finite-value', 'quantité conforme finie positive ou nulle exigée')
  }
  if (!Number.isFinite(ctx.quantiteCommande) || ctx.quantiteCommande < 0) {
    throw new ErreurCharge('non-finite-value', 'quantité commandée finie positive ou nulle exigée')
  }
  if (saisie.quantiteConforme > ctx.quantiteCommande) {
    throw new ErreurCharge(
      'progress-exceeds-quantity',
      `avancement ${saisie.quantiteConforme} supérieur au lot ${ctx.quantiteCommande}`,
    )
  }
  verifierPhases(ctx.phasesRealisees)

  if (ctx.occupationIncertaine) {
    return {
      secondes: ctx.chargeTotaleSecondes,
      origine: 'reservation-incertaine',
      reservationConservee: true,
    }
  }

  if (saisie.resteAFaireValide !== undefined) {
    if (!Number.isSafeInteger(saisie.resteAFaireValide) || saisie.resteAFaireValide < 0) {
      throw new ErreurCharge('invalid-remaining-time', 'reste validé entier positif ou nul exigé')
    }
    return { secondes: saisie.resteAFaireValide, origine: 'reste-valide' }
  }

  const quantityBranch =
    ctx.utiliserQuantiteRestante === true || saisie.quantiteConforme > 0 || ctx.phasesRealisees.length > 0
  if (quantityBranch) {
    if (!ctx.chargeInput || !ctx.detailCharge) {
      throw new ErreurCharge('progress-required', 'le détail et les entrées de charge sont requis pour le reste par quantité')
    }
    const detail = ctx.detailCharge
    if (
      detail.totalSeconds !== ctx.chargeTotaleSecondes ||
      detail.setupSeconds + detail.startupSeconds + detail.runSeconds !== detail.totalSeconds
    ) {
      throw new ErreurCharge('charge-detail-mismatch', 'le détail de charge ne concorde pas avec le total')
    }
    const quantiteRestante = ctx.quantiteCommande - saisie.quantiteConforme
    if (quantiteRestante === 0) return { secondes: 0, origine: 'quantite-restante' }
    if (ctx.phasesRealisees.includes('run')) {
      throw new ErreurCharge('progress-inconsistent', 'marche terminée avec une quantité restante positive')
    }
    const resteCalcule = calculerChargeDetaillee({
      ...ctx.chargeInput,
      quantity: quantiteRestante,
      setupSeconds: ctx.phasesRealisees.includes('setup') ? 0 : ctx.chargeInput.setupSeconds,
      startupSeconds: ctx.phasesRealisees.includes('startup') ? 0 : ctx.chargeInput.startupSeconds,
      derivedRunSeconds: undefined,
    })
    return { secondes: resteCalcule.totalSeconds, origine: 'quantite-restante' }
  }

  if (!Number.isFinite(ctx.debutTravailUtcMs)) {
    throw new ErreurCharge('invalid-progress-timestamp', 'début de travail invalide')
  }
  for (const plage of ctx.plagesOuvertes) {
    if (!Number.isFinite(plage.startUtcMs) || !Number.isFinite(plage.endUtcMs) || plage.endUtcMs <= plage.startUtcMs) {
      throw new ErreurCharge('invalid-progress-timestamp', 'plage ouverte invalide')
    }
  }
  const consomme = travailConsommeSurPlages(
    ctx.chargeTotaleSecondes,
    ctx.plagesOuvertes,
    ctx.debutTravailUtcMs,
    saisie.horodatageUtcMs,
  )
  const restant = Math.ceil(Math.max(0, ctx.chargeTotaleSecondes - consomme))
  if (!Number.isSafeInteger(restant)) {
    throw new ErreurCharge('numeric-overflow', 'reste calculé hors capacité entière sûre')
  }
  return { secondes: restant, origine: 'travail-consomme' }
}

export interface OFPourCharge {
  id: string
  quantity: number
  unit: string
}

export interface AvancementOperation {
  conformingQuantity?: number
  completedPhases?: string[]
  validatedRemainingSeconds?: number
  validatedAtUtcMs?: number
  occupied?: boolean
  occupancyCertain?: boolean
  workStartedAtUtcMs?: number
  openWindows?: Window[]
}

export interface OperationPourCharge {
  id: string
  orderId: string
  quantityReference: number
  quantityReferenceUnit?: string
  rawTimeSeconds: number
  setupSeconds: number
  startupSeconds: number
  efficiencyRatio: number
  derivedRunSeconds?: number
  started?: boolean
  remainingSeconds?: number
  remainingValidatedAtUtcMs?: number
  progress?: AvancementOperation
}

export interface CalculChargesInput {
  workOrders: OFPourCharge[]
  operations: OperationPourCharge[]
  unitConversions?: ConversionUnite[]
  referenceDateUtcMs: number
}

export interface ChargeOperationResult extends ChargeDetail {
  operationId: string
  orderId: string
}

function avecContexte(erreur: unknown, operation: OperationPourCharge): never {
  if (erreur instanceof ErreurCharge) {
    throw new ErreurCharge(erreur.code, erreur.message, operation.id, operation.orderId)
  }
  throw erreur
}

export function calculerChargesOperations(input: CalculChargesInput): ChargeOperationResult[] {
  if (!Number.isFinite(input.referenceDateUtcMs)) {
    throw new ErreurCharge('invalid-progress-timestamp', 'date de référence invalide')
  }
  const ofs = new Map<string, OFPourCharge>()
  for (const of of input.workOrders) {
    if (!of.id) throw new ErreurCharge('work-order-id-required', 'UUID de l’OF absent')
    if (!Number.isFinite(of.quantity)) {
      throw new ErreurCharge('non-finite-value', `quantité invalide pour l’OF ${of.id}`, undefined, of.id)
    }
    if (of.quantity < 0) {
      throw new ErreurCharge('negative-duration', `quantité négative pour l’OF ${of.id}`, undefined, of.id)
    }
    if (!of.unit || of.unit.trim() !== of.unit) {
      throw new ErreurCharge('unit-ambiguous', `unité ambiguë pour l’OF ${of.id}`, undefined, of.id)
    }
    if (ofs.has(of.id)) throw new ErreurCharge('duplicate-work-order', `OF dupliqué : ${of.id}`, undefined, of.id)
    ofs.set(of.id, of)
  }
  for (const operation of input.operations) {
    if (!operation.id) throw new ErreurCharge('operation-id-required', 'UUID de l’opération absent')
    if (!operation.orderId) {
      throw new ErreurCharge('work-order-not-found', 'OF source absent', operation.id, operation.orderId)
    }
  }

  const operations = [...input.operations].sort((a, b) => a.id.localeCompare(b.id))
  const ids = new Set<string>()
  const resultats: ChargeOperationResult[] = []
  for (const operation of operations) {
    if (!operation.id) throw new ErreurCharge('operation-id-required', 'UUID de l’opération absent')
    if (ids.has(operation.id)) {
      throw new ErreurCharge('duplicate-operation', `opération dupliquée : ${operation.id}`, operation.id, operation.orderId)
    }
    ids.add(operation.id)
    const of = ofs.get(operation.orderId)
    if (!of) {
      throw new ErreurCharge('work-order-not-found', `OF source absent : ${operation.orderId}`, operation.id, operation.orderId)
    }

    const chargeInput: ChargeInput = {
      quantity: of.quantity,
      quantityUnit: of.unit,
      quantityReference: operation.quantityReference,
      quantityReferenceUnit: operation.quantityReferenceUnit,
      rawTimeSeconds: operation.rawTimeSeconds,
      setupSeconds: operation.setupSeconds,
      startupSeconds: operation.startupSeconds,
      efficiencyRatio: operation.efficiencyRatio,
      unitConversions: input.unitConversions,
      derivedRunSeconds: operation.derivedRunSeconds,
    }

    try {
      const detail = calculerChargeDetaillee(chargeInput)
      if (!operation.started) {
        if (
          operation.remainingSeconds !== undefined ||
          operation.remainingValidatedAtUtcMs !== undefined ||
          (operation.progress && Object.values(operation.progress).some(value => value !== undefined))
        ) {
          throw new ErreurCharge('unexpected-progress', 'avancement fourni pour une opération non commencée', operation.id, operation.orderId)
        }
        resultats.push({ ...detail, operationId: operation.id, orderId: operation.orderId })
        continue
      }

      const progress = operation.progress ?? {}
      const resteValide = progress.validatedRemainingSeconds ?? operation.remainingSeconds
      const resteValideHorodatage = progress.validatedAtUtcMs ?? operation.remainingValidatedAtUtcMs
      if (resteValide !== undefined && resteValideHorodatage === undefined) {
        throw new ErreurCharge('remaining-validation-required', 'reste validé sans horodatage', operation.id, operation.orderId)
      }
      const phases = progress.completedPhases ?? []
      if (phases.length > 0 && progress.conformingQuantity === undefined) {
        throw new ErreurCharge('produced-quantity-required', 'quantité conforme absente avec phases réalisées', operation.id, operation.orderId)
      }
      if (
        resteValide === undefined &&
        progress.conformingQuantity === undefined &&
        phases.length === 0 &&
        (progress.workStartedAtUtcMs === undefined || progress.openWindows === undefined)
      ) {
        throw new ErreurCharge('progress-required', 'reste validé, quantité ou plages ouvertes requises pour un encours', operation.id, operation.orderId)
      }

      const reste = resteAFaire(
        {
          chargeTotaleSecondes: detail.totalSeconds,
          chargeInput,
          detailCharge: detail,
          quantiteCommande: of.quantity,
          quantiteDejaRealisee: progress.conformingQuantity ?? 0,
          phasesRealisees: phases,
          plagesOuvertes: progress.openWindows ?? [],
          debutTravailUtcMs: progress.workStartedAtUtcMs ?? input.referenceDateUtcMs,
          utiliserQuantiteRestante: progress.conformingQuantity !== undefined,
          occupationIncertaine: progress.occupied === true && progress.occupancyCertain === false,
        },
        {
          quantiteConforme: progress.conformingQuantity ?? 0,
          resteAFaireValide: resteValide,
          horodatageUtcMs: resteValideHorodatage ?? input.referenceDateUtcMs,
        },
      )
      resultats.push({
        ...detail,
        remainingSeconds: reste.secondes,
        origin: reste.origine,
        reservationConservee: reste.reservationConservee ?? false,
        operationId: operation.id,
        orderId: operation.orderId,
      })
    } catch (erreur) {
      avecContexte(erreur, operation)
    }
  }
  return resultats
}

/** Délai fixe de sous-traitance entre deux opérations, valeur initiale 3 600 s écoulées. */
export const DELAI_SOUS_TRAITANCE_SECONDES = 3600
