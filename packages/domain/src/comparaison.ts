import type { PlanOperation, PlanSegment, ZonesStabilite } from './plan.js'
import { zoneDeplacement, type Zone } from './zones.js'

export type StatutDifferenceOperation = 'ajoute' | 'retire' | 'deplace' | 'inchang' | 'non-place'

export interface DifferenceOperationScenario {
  operationId: string
  orderId: string | null
  statut: StatutDifferenceOperation
  avant: PlanSegment[]
  apres: PlanSegment[]
  deltaSeconds: number | null
  zone: Zone | null
  segmentsAjoutes: number
  segmentsRetires: number
  segmentsInchanges: number
}

export interface ReferenceComparaisonScenario {
  sectionId: string
  referenceDate: string
  horizonSeconds: number
  selection: readonly string[]
  planVersionId: string | null
  businessFingerprint: string
}

export interface ResultatComparaisonScenario {
  solverStatus: string | null
  verificationDecision: 'ACCEPTED' | 'REJECTED' | null
}

function triSegments(segments: PlanSegment[]): PlanSegment[] {
  return [...segments].sort((left, right) =>
    left.start - right.start || left.end - right.end || left.slotId.localeCompare(right.slotId),
  )
}

function cleSegment(segment: PlanSegment): string {
  return JSON.stringify([
    segment.slotId,
    segment.start,
    segment.end,
    segment.phases?.setup ?? null,
    segment.phases?.startup ?? null,
    segment.phases?.run ?? null,
    segment.phases?.unallocated ?? null,
  ])
}

function gruper(segments: PlanSegment[]): Map<string, PlanSegment[]> {
  const groups = new Map<string, PlanSegment[]>()
  for (const segment of segments) {
    const group = groups.get(segment.operationId) ?? []
    group.push(segment)
    groups.set(segment.operationId, group)
  }
  return groups
}

export function comparerOperations(
  reference: PlanSegment[],
  variante: PlanSegment[],
  operations: PlanOperation[],
  zones: ZonesStabilite,
): DifferenceOperationScenario[] {
  const referenceParOperation = gruper(reference)
  const varianteParOperation = gruper(variante)
  const operationParId = new Map(operations.map(operation => [operation.id, operation]))
  const operationIds = [...new Set([
    ...operations.map(operation => operation.id),
    ...referenceParOperation.keys(),
    ...varianteParOperation.keys(),
  ])].sort()
  return operationIds.map(operationId => {
    const avant = triSegments(referenceParOperation.get(operationId) ?? [])
    const apres = triSegments(varianteParOperation.get(operationId) ?? [])
    const restantsAvant = [...avant]
    const restantsApres = [...apres]
    let segmentsInchanges = 0
    for (const segment of avant) {
      const index = restantsApres.findIndex(candidate => cleSegment(candidate) === cleSegment(segment))
      if (index < 0) continue
      restantsAvant.splice(restantsAvant.indexOf(segment), 1)
      restantsApres.splice(index, 1)
      segmentsInchanges++
    }
    const deplaces = Math.min(restantsAvant.length, restantsApres.length)
    const segmentsRetires = restantsAvant.length - deplaces
    const segmentsAjoutes = restantsApres.length - deplaces
    let statut: StatutDifferenceOperation
    if (apres.length === 0) statut = 'non-place'
    else if (avant.length === 0) statut = 'ajoute'
    else if (deplaces > 0) statut = 'deplace'
    else if (segmentsAjoutes > 0) statut = 'ajoute'
    else if (segmentsRetires > 0) statut = 'retire'
    else statut = 'inchang'
    const premierAvant = restantsAvant[0]
    const premierApres = restantsApres[0]
    return {
      operationId,
      orderId: operationParId.get(operationId)?.orderId ?? null,
      statut,
      avant,
      apres,
      deltaSeconds: deplaces > 0 && premierAvant && premierApres ? premierApres.start - premierAvant.start : null,
      zone: avant.length + apres.length > 0 ? zoneDeplacement(avant, apres, zones) : null,
      segmentsAjoutes,
      segmentsRetires,
      segmentsInchanges,
    }
  })
}

export function comparabiliteScenarios(
  reference: ReferenceComparaisonScenario,
  variante: ReferenceComparaisonScenario,
): { comparable: boolean; raisons: string[] } {
  const raisons: string[] = []
  if (reference.sectionId !== variante.sectionId) raisons.push('SECTION_DIFFERENTE')
  if (reference.referenceDate !== variante.referenceDate) raisons.push('DATE_REFERENCE_DIFFERENTE')
  if (reference.horizonSeconds !== variante.horizonSeconds) raisons.push('HORIZON_DIFFERENT')
  if (JSON.stringify([...reference.selection].sort()) !== JSON.stringify([...variante.selection].sort())) {
    raisons.push('SELECTION_DIFFERENTE')
  }
  if (reference.planVersionId !== variante.planVersionId) raisons.push('REFERENCE_PLAN_DIFFERENTE')
  if (reference.businessFingerprint !== variante.businessFingerprint) raisons.push('CONTRAINTES_METIER_DIFFERENTES')
  return { comparable: raisons.length === 0, raisons }
}

export function comparabiliteResultatScenario(
  resultat: ResultatComparaisonScenario,
): { comparable: boolean; raisons: string[] } {
  const raisons: string[] = []
  if (!resultat.solverStatus || !['OPTIMAL', 'FEASIBLE'].includes(resultat.solverStatus)) {
    raisons.push('STATUT_SOLVEUR_SANS_PLAN_COMPARABLE')
  }
  if (resultat.verificationDecision !== 'ACCEPTED') raisons.push('VERIFICATION_INDEPENDANTE_NON_ACCEPTEE')
  return { comparable: raisons.length === 0, raisons }
}

export function segmentsResultatScenario(payload: unknown): PlanSegment[] | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const segments = (payload as { segments?: unknown }).segments
  if (!Array.isArray(segments)) return null
  const resultat: PlanSegment[] = []
  for (const value of segments) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
    const segment = value as Record<string, unknown>
    if (
      typeof segment.operationId !== 'string' || typeof segment.slotId !== 'string' ||
      !Number.isSafeInteger(segment.start) || !Number.isSafeInteger(segment.end)
    ) return null
    const start = segment.start as number
    const end = segment.end as number
    if (end <= start) return null
    let phases: PlanSegment['phases']
    if (segment.phases !== null && segment.phases !== undefined) {
      if (typeof segment.phases !== 'object' || Array.isArray(segment.phases)) return null
      const valuePhases = segment.phases as Record<string, unknown>
      if (['setup', 'startup', 'run', 'unallocated'].some(key => !Number.isSafeInteger(valuePhases[key]))) return null
      phases = {
        setup: valuePhases.setup as number,
        startup: valuePhases.startup as number,
        run: valuePhases.run as number,
        unallocated: valuePhases.unallocated as number,
      }
    }
    resultat.push({ operationId: segment.operationId, slotId: segment.slotId, start, end, phases })
  }
  return resultat
}
