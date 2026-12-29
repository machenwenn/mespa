import type { SimulationInput } from '@mespa/contracts'
import { phaseSecondsTotal, type PlanSegment } from '@mespa/domain'
import {
  construirePhotographieDansTransaction,
  contexteDomainDepuisPhotographie,
  enTransaction,
  engagerVersionInitiale,
  poserVerrou,
} from '@mespa/persistence'
import type { Pool } from 'pg'

import {
  ORIGINE_MS,
  atelierManifest,
  stableUuid,
  type E2EWorld,
} from './e2e-02-types'

interface PendingOperation {
  sectionKey: 'A' | 'B'
  operation: SimulationInput['operations'][number]
  orderKey: string
}

export interface ScheduledSegment extends PlanSegment {
  sectionKey: 'A' | 'B'
  orderKey: string
  baseSetupSeconds: number
  remainingSeconds: number
}

async function photograph(pool: Pool, world: E2EWorld, sectionKey: 'A' | 'B', actorId: string) {
  return enTransaction(pool, client => construirePhotographieDansTransaction(client, {
    sectionId: world.sections[sectionKey].id,
    acteurId: actorId,
    correlationId: stableUuid(atelierManifest.idNamespace, `photo:${sectionKey}:${Object.keys(world.orders).length}`),
    referenceDate: new Date(ORIGINE_MS),
    horizonSeconds: atelierManifest.horizonSeconds,
    profileId: world.sections[sectionKey].profileId,
    parameters: { seed: 42, threads: 1, timeBudgetSeconds: 5 },
    hypotheses: [],
    hypothesesCanonical: [],
  }))
}

type AtelierPhotograph = Awaited<ReturnType<typeof photograph>>

function expectedSetupSeconds(
  photo: AtelierPhotograph,
  sectionId: string,
  operation: SimulationInput['operations'][number],
  previousKey: string | null | undefined,
): number {
  const base = operation.phaseDurations.setup
  if (operation.setupKey === undefined) return base
  const rules = photo.input.setupRules ?? []
  if (previousKey !== null && previousKey !== undefined) {
    const rule = rules.find(candidate => candidate.sectionId === sectionId && candidate.fromSetupKey === previousKey && candidate.toSetupKey === operation.setupKey)
    if (rule) return rule.setupSeconds
    return previousKey === operation.setupKey ? 0 : base
  }
  const possible = new Set([
    base,
    0,
    ...rules.filter(rule => rule.sectionId === sectionId && rule.toSetupKey === operation.setupKey).map(rule => rule.setupSeconds),
  ])
  if (possible.size !== 1) throw new Error(`réglage initial ambigu pour ${operation.id}`)
  return [...possible][0]!
}

async function scheduleAtelier(pool: Pool, world: E2EWorld): Promise<ScheduledSegment[]> {
  const photos = {
    A: await photograph(pool, world, 'A', world.schedulerAId),
    B: await photograph(pool, world, 'B', world.schedulerCId),
  }
  const slotKeys = new Map<string, string | null>()
  for (const photo of Object.values(photos)) {
    for (const resource of photo.input.resources) {
      for (const slot of resource.slots) slotKeys.set(slot.id, slot.initialSetupKey ?? null)
    }
  }
  const orderKeys = new Map(Object.entries(world.orders).map(([key, order]) => [order.orderId, key] as const))
  const pending: PendingOperation[] = []
  for (const sectionKey of ['A', 'B'] as const) {
    for (const operation of photos[sectionKey].input.operations) {
      pending.push({ sectionKey, operation, orderKey: orderKeys.get(operation.orderId) ?? operation.orderId })
    }
  }
  pending.sort((left, right) => {
    if (left.sectionKey !== right.sectionKey) return left.sectionKey.localeCompare(right.sectionKey)
    const orderCompare = left.orderKey.localeCompare(right.orderKey, 'en', { numeric: true })
    return orderCompare || left.operation.label.localeCompare(right.operation.label, 'en', { numeric: true }) || left.operation.id.localeCompare(right.operation.id)
  })
  const scheduled: ScheduledSegment[] = []
  const ends = new Map<string, number>()
  let cursor = atelierManifest.initialPlanStartSeconds
  while (pending.length > 0) {
    const index = pending.findIndex(candidate => candidate.operation.predecessors.every(predecessor => ends.has(predecessor.operationId) || predecessor.completedAt))
    if (index < 0) throw new Error('graphe ATELIER cyclique ou prédécesseur absent')
    const candidate = pending.splice(index, 1)[0]!
    const operation = candidate.operation
    const predecessorEnd = Math.max(0, ...operation.predecessors.map(predecessor => {
      const end = ends.get(predecessor.operationId)
      return end === undefined ? 0 : end + predecessor.minDelaySeconds
    }))
    const start = Math.max(cursor, predecessorEnd, (Date.parse(operation.earliestStart) - ORIGINE_MS) / 1000)
    const slotId = [...operation.eligibleSlotIds].sort()[0]!
    const setup = expectedSetupSeconds(
      photos[candidate.sectionKey],
      world.sections[candidate.sectionKey].id,
      operation,
      slotKeys.get(slotId),
    )
    const phases = {
      setup,
      startup: operation.phaseDurations.startup,
      run: operation.phaseDurations.run,
      unallocated: 0,
    }
    const end = start + setup + phases.startup + phases.run
    scheduled.push({
      sectionKey: candidate.sectionKey,
      orderKey: candidate.orderKey,
      operationId: operation.id,
      slotId,
      start,
      end,
      phases,
      baseSetupSeconds: operation.phaseDurations.setup,
      remainingSeconds: operation.calculatedRemainingSeconds ?? operation.remainingSeconds ?? phaseSecondsTotal(phases),
    })
    slotKeys.set(slotId, operation.setupKey ?? null)
    ends.set(operation.id, end)
    cursor = end
  }
  return scheduled
}

async function contextFor(pool: Pool, world: E2EWorld, sectionKey: 'A' | 'B', actorId: string) {
  const photo = await photograph(pool, world, sectionKey, actorId)
  return contexteDomainDepuisPhotographie(photo.input, new Date(ORIGINE_MS)).contexte
}

export async function engageAtelierInitialPlan(pool: Pool, world: E2EWorld): Promise<{ segments: ScheduledSegment[]; locks: number }> {
  const segments = await scheduleAtelier(pool, world)
  for (const sectionKey of ['A', 'B'] as const) {
    const actorId = sectionKey === 'A' ? world.schedulerAId : world.schedulerCId
    const context = await contextFor(pool, world, sectionKey, actorId)
    await engagerVersionInitiale(pool, {
      sectionId: world.sections[sectionKey].id,
      acteurId: actorId,
      correlationId: stableUuid(atelierManifest.idNamespace, `plan-init:${sectionKey}`),
      cleIdempotence: stableUuid(atelierManifest.idNamespace, `plan-init-key:${sectionKey}`),
      motif: `Plan initial ATELIER ${sectionKey} depuis les gammes figées`,
      segments: segments.filter(segment => segment.sectionKey === sectionKey).map(segment => ({
        operationId: segment.operationId,
        slotId: segment.slotId,
        startAt: new Date(ORIGINE_MS + segment.start * 1000),
        endAt: new Date(ORIGINE_MS + segment.end * 1000),
        phases: segment.phases,
      })),
      contexte: context,
    })
  }
  const lockCandidates = segments
    .filter(segment => !['OF-1', 'OF-2'].includes(segment.orderKey))
    .filter(segment => segment.phases?.setup === segment.baseSetupSeconds)
    .filter(segment => segment.end - segment.start === segment.remainingSeconds)
    .slice(0, atelierManifest.lockCount)
  if (lockCandidates.length !== atelierManifest.lockCount) {
    throw new Error(`ATELIER : ${lockCandidates.length} verrous cohérents disponibles au lieu de ${atelierManifest.lockCount}`)
  }
  for (const [index, segment] of lockCandidates.entries()) {
    const actorId = segment.sectionKey === 'A' ? world.schedulerAId : world.schedulerCId
    const context = await contextFor(pool, world, segment.sectionKey, actorId)
    await poserVerrou(pool, {
      sectionId: world.sections[segment.sectionKey].id,
      operationId: segment.operationId,
      versionAttendue: 1,
      contexte: context,
      acteurId: actorId,
      correlationId: stableUuid(atelierManifest.idNamespace, `lock:${index}`),
      cleIdempotence: stableUuid(atelierManifest.idNamespace, `lock-key:${index}`),
      motif: `Verrou initial ATELIER ${index + 1}`,
    })
  }
  return { segments, locks: lockCandidates.length }
}
