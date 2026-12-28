// Priorités configurables et explicables (REQ-APS-003, cas PRI-01).
// Ordre des rangs 1-2 protecteur (commencé, verrouillé) ; les rangs métier 3-6 sont
// réordonnables par profil de section. Départage final stable par identifiant (UUID).

import type { PlanOperation } from './plan.js'

export type Critere = 'started' | 'locked' | 'urgence' | 'risqueRetard' | 'echeance' | 'anciennete'

export const ORDRE_INITIAL: Critere[] = ['started', 'locked', 'urgence', 'risqueRetard', 'echeance', 'anciennete']

export interface ContextePriorite {
  /** Fin au plus tôt estimée de la chaîne restante, pour la marge (risque de retard). */
  finAuPlusTot: (op: PlanOperation) => number
  ordre: Critere[]
  comparer?: (a: PlanOperation, b: PlanOperation) => number
}

function valeur(op: PlanOperation, critere: Critere, ctx: ContextePriorite): number {
  switch (critere) {
    case 'started': return op.started ? 0 : 1
    case 'locked': return op.locked ? 0 : 1
    case 'urgence': return op.urgent ? 0 : 1
    case 'risqueRetard': {
      if (op.dueSeconds === undefined) return Number.POSITIVE_INFINITY
      return op.dueSeconds - ctx.finAuPlusTot(op)
    }
    case 'echeance': return op.dueSeconds ?? Number.POSITIVE_INFINITY
    case 'anciennete': return op.createdSeconds
  }
}

/** Comparateur de priorité ; ex æquo résolus par identifiant (départage stable UUID). */
export function comparerPriorite(a: PlanOperation, b: PlanOperation, ctx: ContextePriorite): number {
  const comparaisonExplicite = ctx.comparer?.(a, b) ?? 0
  if (comparaisonExplicite !== 0) return comparaisonExplicite
  for (const critere of ctx.ordre) {
    const va = valeur(a, critere, ctx)
    const vb = valeur(b, critere, ctx)
    if (va !== vb) return va - vb
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Valeurs affichables ayant départagé deux OF (REQ-APS-003). */
export function explicationDepartage(a: PlanOperation, b: PlanOperation, ctx: ContextePriorite): string[] {
  const lignes: string[] = []
  for (const critere of ctx.ordre) {
    const va = valeur(a, critere, ctx)
    const vb = valeur(b, critere, ctx)
    if (va !== vb) lignes.push(`${critere}: ${va} vs ${vb}`)
  }
  return lignes
}

export type ProfileCriterionCode = 'started' | 'locked' | 'urgency' | 'latenessRisk' | 'dueDate' | 'seniority'

export interface ProfileCriterion {
  rank: number
  code: ProfileCriterionCode
  weight: number
  enabled?: boolean
}

export interface OrderPriorityData {
  id: string
  started: boolean
  locked: boolean
  dueSeconds?: number
  createdSeconds: number
  referenceSeconds: number
  horizonSeconds: number
  earliestFinishSeconds?: number
  urgency?: {
    declared: boolean
    validUntilSeconds?: number
    weight?: number
  }
  urgencyHypothesisWeight?: number
}

export interface CriterionExplanation {
  code: ProfileCriterionCode
  rank: number
  enabled: boolean
  weight: number
  rawValue: number | null
  unit: 'seconds' | 'boolean' | 'score'
  normalizedValue: number
  coefficient: number
  contribution: number
  active: boolean
  missing: boolean
}

export interface OrderPriorityExplanation {
  orderId: string
  score: number
  weight: number
  priorityClass: string
  priorityClassRank: number
  startingRank: number
  criteria: CriterionExplanation[]
  urgency: {
    declared: boolean
    active: boolean
    expired: boolean
    weight: number
  }
}

const MAXIMUM_SCORE = 1_000_000

function clamp(value: number, minimum = 0, maximum = 100): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function urgencyState(order: OrderPriorityData): { active: boolean; expired: boolean; weight: number } {
  const declared = order.urgency?.declared === true
  const expired = declared && order.urgency?.validUntilSeconds !== undefined && order.urgency.validUntilSeconds <= order.referenceSeconds
  const active = declared && !expired
  const weight = order.urgencyHypothesisWeight ?? order.urgency?.weight ?? 1
  return { active, expired, weight }
}

function rawCriterion(order: OrderPriorityData, code: ProfileCriterionCode, urgencyActive: boolean): number | null {
  switch (code) {
    case 'started': return order.started ? 0 : 1
    case 'locked': return order.locked ? 0 : 1
    case 'urgency': return urgencyActive ? 0 : 1
    case 'latenessRisk': return order.dueSeconds === undefined || order.earliestFinishSeconds === undefined
      ? null
      : order.dueSeconds - order.earliestFinishSeconds
    case 'dueDate': return order.dueSeconds ?? null
    case 'seniority': return order.createdSeconds
  }
}

function normalizedCriterion(order: OrderPriorityData, code: ProfileCriterionCode, raw: number | null, urgencyActive: boolean): number {
  if (raw === null) return 0
  switch (code) {
    case 'started': return order.started ? 100 : 0
    case 'locked': return order.locked ? 100 : 0
    case 'urgency': return urgencyActive ? 100 : 0
    case 'latenessRisk':
      if (raw < 0) return 100
      if (raw === 0) return 75
      if (raw <= order.horizonSeconds / 3) return 50
      if (raw <= 2 * order.horizonSeconds / 3) return 25
      return 0
    case 'dueDate': return clamp(100 - Math.floor(Math.max(0, raw) / order.horizonSeconds * 100))
    case 'seniority': return clamp(Math.floor(Math.max(0, order.referenceSeconds - raw) / order.horizonSeconds * 100))
  }
}

function compareNullable(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a - b
}

export function evaluerPrioritesOrders(
  orders: OrderPriorityData[],
  criteria: ProfileCriterion[],
): OrderPriorityExplanation[] {
  const orderedCriteria = [...criteria].sort((a, b) => a.rank - b.rank)
  const urgencies = new Map(orders.map(order => [order.id, urgencyState(order)]))
  const compare = (a: OrderPriorityData, b: OrderPriorityData): number => {
    if (a.started !== b.started) return a.started ? -1 : 1
    if (a.locked !== b.locked) return a.locked ? -1 : 1
    for (const criterion of orderedCriteria) {
      if (criterion.rank < 3 || criterion.enabled === false) continue
      const urgencyA = urgencies.get(a.id)!.active
      const urgencyB = urgencies.get(b.id)!.active
      const difference = compareNullable(
        rawCriterion(a, criterion.code, urgencyA),
        rawCriterion(b, criterion.code, urgencyB),
      )
      if (difference !== 0) return difference
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  }
  const sorted = [...orders].sort(compare)
  const ranks = new Map(sorted.map((order, index) => [order.id, index + 1]))
  return sorted.map(order => {
    const urgency = urgencies.get(order.id)!
    let score = 0
    let priorityClass = 'standard'
    let priorityClassRank = 99
    const explanations = orderedCriteria.map(criterion => {
      const enabled = criterion.rank <= 2 || criterion.enabled !== false
      const raw = rawCriterion(order, criterion.code, urgency.active)
      const normalizedValue = normalizedCriterion(order, criterion.code, raw, urgency.active)
      const coefficient = criterion.rank >= 3 && enabled ? criterion.weight * (7 - criterion.rank) : 0
      const urgencyMultiplier = criterion.code === 'urgency' ? urgency.weight : 1
      const contribution = enabled ? normalizedValue * coefficient * urgencyMultiplier : 0
      score += contribution
      if (enabled && criterion.rank >= 3 && normalizedValue > 0 && priorityClass === 'standard') {
        priorityClass = criterion.code
        priorityClassRank = criterion.rank
      }
      const unit: CriterionExplanation['unit'] = criterion.code === 'urgency' || criterion.code === 'started' || criterion.code === 'locked'
        ? 'boolean'
        : criterion.code === 'seniority' || criterion.code === 'dueDate' || criterion.code === 'latenessRisk'
          ? 'seconds'
          : 'score'
      return {
        code: criterion.code,
        rank: criterion.rank,
        enabled,
        weight: criterion.weight,
        rawValue: raw,
        unit,
        normalizedValue,
        coefficient,
        contribution,
        active: criterion.code === 'urgency' ? urgency.active : raw !== null,
        missing: raw === null,
      }
    })
    score = Math.min(MAXIMUM_SCORE, Math.round(score))
    return {
      orderId: order.id,
      score,
      weight: Math.max(1, score),
      priorityClass,
      priorityClassRank,
      startingRank: ranks.get(order.id)!,
      criteria: explanations,
      urgency: {
        declared: order.urgency?.declared === true,
        active: urgency.active,
        expired: urgency.expired,
        weight: urgency.weight,
      },
    }
  })
}
