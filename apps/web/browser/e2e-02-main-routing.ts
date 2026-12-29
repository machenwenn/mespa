import { expect } from '@playwright/test'
import { creerEffectifAdmin } from '@mespa/persistence'

import { AdminUI } from './e2e-02-ui'
import { commandBase, prepareAtelierReferences } from './e2e-02-fixtures'
import {
  createOrderThroughServices,
  createRoutingThroughServices,
  prepareAtelierOrders,
  prepareAtelierRoutings,
} from './e2e-02-orders'
import type { ScenarioContext } from './e2e-02-scenario-types'
import {
  H,
  atelierManifest,
  iso,
  type AtelierManifest,
} from './e2e-02-types'

function mainRouting(ctx: ScenarioContext): AtelierManifest['routings'][number] {
  const routing = atelierManifest.routings.find(candidate => candidate.key === 'A-GAM-4')!
  if (ctx.profile === 'ATELIER') return routing
  return {
    ...routing,
    steps: routing.steps.map(step => ({ ...step, resourceGroupKey: 'G-A-1', workforcePoolKey: 'P1' })),
  }
}

export async function prepareMainRoutingAndOrders(ctx: ScenarioContext): Promise<void> {
  const { world, adminPage, profile } = ctx
  const routing = mainRouting(ctx)
  const ui = new AdminUI(adminPage)
  await ui.setFields(ui.card('Enregistrer un brouillon de gamme'), {
    siteId: 'SITE-E2E — Europe/Paris',
    articleCode: routing.articleCode,
    unit: 'piece',
    revisionCode: routing.revisionCode,
    revisionVersion: '1',
    routingCode: routing.routingCode,
    routingVersion: '1',
    validFrom: '2020-01-01T00:00:00Z',
    validTo: '2030-01-01T00:00:00Z',
    reason: 'Publication navigateur GAM-02 E2E-02',
  })
  for (const [index, step] of routing.steps.entries()) {
    if (index > 0) await adminPage.getByRole('button', { name: 'Ajouter une opération' }).click()
    const operation = adminPage.locator('.routing-editor > fieldset.card').nth(index)
    await operation.getByLabel('Code', { exact: true }).fill(step.code)
    await operation.getByLabel('Quantité de référence').fill(String(step.quantityReference))
    await operation.getByLabel('Temps brut (s)').fill(String(step.rawTimeSeconds))
    await operation.getByLabel('Réglage (s)').fill(String(step.setupSeconds))
    await operation.getByLabel('Démarrage (s)').fill(String(step.startupSeconds))
    await operation.getByLabel('Efficience (ratio)').fill(String(step.efficiencyRatio))
    await operation.getByLabel('Interruptible', { exact: true }).selectOption(String(step.interruptible))
    await operation.getByLabel('Pauses', { exact: true }).selectOption(step.pauseRule)
    await operation.getByLabel('Clé de réglage (facultative)').fill(step.setupKey)
    await operation.getByLabel(/Prédécesseurs/).fill(step.predecessors.map(predecessor =>
      `${predecessor.code}:${predecessor.delaySeconds}${predecessor.maxDelaySeconds ? `:${predecessor.maxDelaySeconds}` : ''}`,
    ).join(','))
    const group = atelierManifest.resourceGroups.find(candidate => candidate.key === step.resourceGroupKey)!
    await operation.getByLabel(group.code, { exact: true }).check()
    for (const poolKey of Object.keys(world.pools)) {
      const needs = poolKey === step.workforcePoolKey ? step.workforce : { setup: 0, startup: 0, run: 0 }
      await operation.getByLabel(`${step.code} ${poolKey} réglage`, { exact: true }).fill(String(needs.setup))
      await operation.getByLabel(`${step.code} ${poolKey} démarrage`, { exact: true }).fill(String(needs.startup))
      await operation.getByLabel(`${step.code} ${poolKey} marche`, { exact: true }).fill(String(needs.run))
    }
  }
  const draft = await ui.submit<{ routingId: string; articleRevisionId: string; lockVersion: number }>('Enregistrer un brouillon de gamme')
  await ui.setFields(ui.card('Publier un brouillon immuable'), {
    routing: `${routing.articleCode} ${routing.revisionCode} — ${routing.routingCode} (v${draft.lockVersion})`,
    reason: 'Publication immuable GAM-02 E2E-02',
  })
  const published = await ui.submit<{ routingId: string; articleRevisionId: string }>('Publier un brouillon immuable')
  world.routings[routing.key] = {
    routingId: published.routingId,
    articleRevisionId: published.articleRevisionId,
    revisionCode: routing.revisionCode,
    revisionVersion: 1,
  }
  const orderDefinition = atelierManifest.workOrders.find(order => order.key === 'OF-1')!
  await ui.setFields(ui.card('Créer un OF'), {
    sectionId: 'ATELIER-A — Atelier A ATELIER',
    articleRevisionId: `${routing.articleCode} ${routing.revisionCode} v1 — piece`,
    quantity: '1', unit: 'piece', dueAt: orderDefinition.dueAt,
    source: 'ATELIER', number: orderDefinition.reference, sequence: '1',
    urgencyMotive: orderDefinition.urgency?.motive ?? '',
    urgencyWeight: orderDefinition.urgency ? String(orderDefinition.urgency.weight) : '',
    urgencyValidUntil: orderDefinition.urgency?.validUntil ?? '',
    reason: 'Création navigateur OF GAM-02 E2E-02',
  })
  const created = await ui.submit<{ workOrderId: string }>('Créer un OF')
  const preview = await ui.releasePreview(`${orderDefinition.reference} (v1)`)
  expect(preview.totalSeconds).toBe(39600)
  expect(preview.operations).toHaveLength(4)
  const released = await ui.confirmRelease('Libération navigateur GAM-02 E2E-02')
  expect(released.workOrderId).toBe(created.workOrderId)
  expect(released.totalSeconds).toBe(39600)
  expect(released.operationIds).toHaveLength(4)
  world.orders['OF-1'] = {
    orderId: created.workOrderId,
    operationIds: released.operationIds,
    reference: orderDefinition.reference,
    sectionKey: 'A',
    routingKey: routing.key,
  }
  const stored = await ctx.runtime.pool.query<{ operations: number; seconds: number; slots: number }>(
    `SELECT count(o.operation_id)::int AS operations, sum(o.duration_seconds)::int AS seconds,
       (SELECT count(*)::int FROM routing_step_slot rss JOIN routing_step rs ON rs.id = rss.step_id WHERE rs.routing_id = $2) AS slots
     FROM work_order_operation o WHERE o.work_order_id = $1`,
    [created.workOrderId, published.routingId],
  )
  expect(stored.rows[0]).toEqual({ operations: 4, seconds: 39600, slots: 8 })
  ctx.record('gam02', { operations: 4, totalSeconds: 39600, stored: stored.rows[0] })
  if (profile === 'ATELIER') {
    await prepareAtelierReferences(ctx.runtime.pool, world)
    await prepareAtelierRoutings(ctx.runtime.pool, world)
    await prepareAtelierOrders(ctx.runtime.pool, world)
  } else {
    const workforce = await creerEffectifAdmin(ctx.runtime.pool, commandBase(world, world.adminId, 'pool:P2:MICRO', 'Effectif P2 MICRO'), {
      schemaVersion: 1,
      kind: 'workforce.create',
      reason: 'Effectif P2 MICRO',
      sectionId: world.sections.B.id,
      code: 'P2',
      windows: [
        { startAt: iso(0), endAt: iso(24 * H), headcount: 4 },
        { startAt: iso(24 * H), endAt: iso(48 * H), headcount: 3 },
        { startAt: iso(48 * H), endAt: iso(atelierManifest.horizonSeconds), headcount: 2 },
      ],
    })
    world.pools.P2 = { id: workforce.poolId, ownerSectionKey: 'B' }
    const base = atelierManifest.routings.find(candidate => candidate.key === 'A-GAM-4')!
    await createRoutingThroughServices(ctx.runtime.pool, world, {
      ...base,
      key: 'B-GAM-4',
      sectionKey: 'B',
      articleCode: 'ART-B-MICRO',
      revisionCode: 'REV-B-MICRO',
      routingCode: 'GAM-B-MICRO',
      steps: base.steps.map(step => ({ ...step, resourceGroupKey: 'G-B-1', workforcePoolKey: 'P2' })),
    })
    await createOrderThroughServices(ctx.runtime.pool, world, {
      key: 'OF-MICRO-2', sectionKey: 'A', routingKey: routing.key, reference: 'OF-MICRO-002', dueAt: iso(20 * 86400), urgency: null,
    })
    await createOrderThroughServices(ctx.runtime.pool, world, {
      key: 'OF-B-1', sectionKey: 'B', routingKey: 'B-GAM-4', reference: 'OF-MICRO-B-001', dueAt: iso(20 * 86400), urgency: null,
    })
  }
}
