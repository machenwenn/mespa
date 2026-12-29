import type { RoutingStepInput } from '@mespa/contracts'
import {
  creerOFAdmin,
  enregistrerBrouillonGammeAdmin,
  libererOFAdmin,
  publierGammeAdmin,
  soumettreSimulationServeur,
} from '@mespa/persistence'
import type { Pool, PoolClient } from 'pg'

import { commandBase } from './e2e-02-fixtures'
import {
  ORIGINE_MS,
  atelierManifest,
  stableUuid,
  type AtelierManifest,
  type AtelierStep,
  type E2EWorld,
  type OrderWorld,
} from './e2e-02-types'

export function routingSteps(world: E2EWorld, steps: AtelierStep[]): RoutingStepInput[] {
  return steps.map(step => ({
    code: step.code,
    position: step.position,
    quantityReference: step.quantityReference,
    quantityUnit: step.quantityUnit,
    rawTimeSeconds: step.rawTimeSeconds,
    rawTimeUnit: step.rawTimeUnit,
    setupSeconds: step.setupSeconds,
    startupSeconds: step.startupSeconds,
    efficiencyRatio: step.efficiencyRatio,
    efficiencyUnit: step.efficiencyUnit,
    interruptible: step.interruptible,
    pauseRule: step.pauseRule,
    setupKey: step.setupKey,
    slotIds: [],
    groupIds: [world.resourceGroups[step.resourceGroupKey]!.id],
    workforce: [{ poolId: world.pools[step.workforcePoolKey]!.id, ...step.workforce }],
    predecessors: step.predecessors,
  }))
}

export async function createRoutingThroughServices(
  pool: Pool,
  world: E2EWorld,
  routing: AtelierManifest['routings'][number],
): Promise<void> {
  const draft = await enregistrerBrouillonGammeAdmin(pool, commandBase(world, world.adminId, `routing-draft:${routing.key}`, `Brouillon ${routing.key}`), {
    schemaVersion: 1,
    kind: 'routing.draft',
    reason: `Brouillon ${routing.key}`,
    siteId: world.siteId,
    articleCode: routing.articleCode,
    unit: 'piece',
    revisionCode: routing.revisionCode,
    revisionVersion: 1,
    routingCode: routing.routingCode,
    routingVersion: 1,
    steps: routingSteps(world, routing.steps),
  })
  const published = await publierGammeAdmin(pool, commandBase(world, world.adminId, `routing-publish:${routing.key}`, `Publication ${routing.key}`), {
    schemaVersion: 1,
    kind: 'routing.publish',
    reason: `Publication ${routing.key}`,
    routingId: draft.routingId,
    expectedVersion: draft.lockVersion,
  })
  world.routings[routing.key] = {
    routingId: published.routingId,
    articleRevisionId: published.articleRevisionId,
    revisionCode: routing.revisionCode,
    revisionVersion: 1,
  }
}

export async function prepareAtelierRoutings(pool: Pool, world: E2EWorld): Promise<void> {
  for (const routing of atelierManifest.routings) {
    if (world.routings[routing.key]) continue
    await createRoutingThroughServices(pool, world, routing)
  }
}

export async function createOrderThroughServices(
  pool: Pool,
  world: E2EWorld,
  input: { key: string; sectionKey: 'A' | 'B'; routingKey: string; reference: string; dueAt: string; urgency?: { motive: string; weight: number; validUntil: string } | null },
): Promise<OrderWorld> {
  const routing = world.routings[input.routingKey]!
  const created = await creerOFAdmin(pool, commandBase(world, world.adminId, `order:${input.key}`, `Création ${input.reference}`), {
    schemaVersion: 1,
    kind: 'work-order.create',
    reason: `Création ${input.reference}`,
    sectionId: world.sections[input.sectionKey].id,
    articleRevisionId: routing.articleRevisionId,
    quantity: 1,
    unit: 'piece',
    dueAt: input.dueAt,
    externalRef: { source: 'ATELIER', number: input.reference },
    urgency: input.urgency ?? undefined,
  })
  const released = await libererOFAdmin(pool, commandBase(world, world.adminId, `release:${input.key}`, `Libération ${input.reference}`), {
    schemaVersion: 1,
    kind: 'work-order.release',
    reason: `Libération ${input.reference}`,
    workOrderId: created.workOrderId,
    expectedVersion: created.version,
    confirmation: true,
  })
  const order = {
    orderId: created.workOrderId,
    operationIds: released.operationIds,
    reference: input.reference,
    sectionKey: input.sectionKey,
    routingKey: input.routingKey,
  }
  world.orders[input.key] = order
  return order
}

export async function prepareAtelierOrders(pool: Pool, world: E2EWorld): Promise<void> {
  for (const order of atelierManifest.workOrders) {
    if (world.orders[order.key]) continue
    await createOrderThroughServices(pool, world, order)
  }
}

export async function submitAtelierFullSimulation(pool: Pool, world: E2EWorld, sectionKey: 'A' | 'B') {
  return soumettreSimulationServeur(pool, {
    acteurId: sectionKey === 'A' ? world.schedulerAId : world.schedulerCId,
    correlationId: stableUuid(atelierManifest.idNamespace, `full-simulation:${sectionKey}:correlation`),
    cleIdempotence: stableUuid(atelierManifest.idNamespace, `full-simulation:${sectionKey}:key`),
    referenceDate: new Date(ORIGINE_MS),
    commande: {
      schemaVersion: 1,
      sectionId: world.sections[sectionKey].id,
      horizonSeconds: atelierManifest.horizonSeconds,
      profileId: world.sections[sectionKey].profileId,
      label: `ATELIER complet section ${sectionKey} 50 OF`,
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 90, deterministicTimeBudget: 60 },
      hypotheses: [],
    },
  })
}

export async function independentCardinalities(pool: Pool | PoolClient, world: E2EWorld) {
  const sectionIds = [world.sections.A.id, world.sections.B.id]
  const result = await pool.query<{
    sections: number
    machines: number
    orders: number
    operations: number
    urgent: number
    maintenances: number
    locks: number
    segments: number
  }>(`
    SELECT
      (SELECT count(*)::int FROM section WHERE id = ANY($1::uuid[])) AS sections,
      (SELECT count(*)::int FROM resource WHERE section_id = ANY($1::uuid[])) AS machines,
      (SELECT count(*)::int FROM work_order WHERE section_id = ANY($1::uuid[])) AS orders,
      (SELECT count(*)::int FROM work_order_operation o JOIN work_order w ON w.id = o.work_order_id WHERE w.section_id = ANY($1::uuid[])) AS operations,
      (SELECT count(*)::int FROM work_order WHERE section_id = ANY($1::uuid[]) AND urgency_declared) AS urgent,
      (SELECT count(*)::int FROM calendar_exception e JOIN calendar c ON c.id = e.calendar_id WHERE c.site_id = $2 AND e.kind = 'maintenance') AS maintenances,
      (SELECT count(*)::int FROM manual_lock WHERE section_id = ANY($1::uuid[]) AND removed_at IS NULL) AS locks,
      (SELECT count(*)::int FROM plan_segment_active WHERE section_id = ANY($1::uuid[])) AS segments
  `, [sectionIds, world.siteId])
  return result.rows[0]!
}
