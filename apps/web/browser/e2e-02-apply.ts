import { expect } from '@playwright/test'
import { SimulationApplyResponse } from '@mespa/contracts'

import {
  confirmApplication,
  createScenario,
  expectVersion,
  openPlanning,
  previewApplication,
  replayHeaders,
  selectApplyOrders,
  selectScenarioOrders,
  waitScenario,
} from './e2e-02-planning-ui'
import { planSnapshot, postCsrf, type ScenarioContext } from './e2e-02-scenario-types'
import type { SimulationRunState } from './e2e-02-simulation'
import { H, atelierManifest, stableUuid } from './e2e-02-types'

async function activeOperations(ctx: ScenarioContext, orderKey: string) {
  const ids = ctx.world.orders[orderKey]!.operationIds
  const result = await ctx.runtime.pool.query<{ operation_id: string; slot_id: string; start_at: Date; end_at: Date }>(
    `SELECT operation_id, slot_id, start_at, end_at FROM plan_segment_active
     WHERE operation_id = ANY($1::uuid[]) ORDER BY operation_id, start_at`,
    [ids],
  )
  return result.rows.map(row => ({
    operationId: row.operation_id,
    slotId: row.slot_id,
    startAt: row.start_at.toISOString(),
    endAt: row.end_at.toISOString(),
  }))
}

export async function recalculateApplyAndReplay(ctx: ScenarioContext, state: SimulationRunState): Promise<SimulationRunState> {
  const { world, runtime, pageA, contextA, contextB, pageB } = ctx
  await openPlanning(pageA, runtime, world.sections.A.id)
  const orderIds = ctx.profile === 'ATELIER'
    ? [world.orders[ctx.orderKeys[0]]!.orderId]
    : ctx.orderKeys.map(key => world.orders[key]!.orderId)
  await selectScenarioOrders(pageA, orderIds)
  await pageA.getByTestId('scenario-horizon').fill(String(ctx.profile === 'ATELIER' ? atelierManifest.horizonSeconds : 200 * H))
  const recalc = await createScenario(pageA, `Recalcul après conflit E2E-02 ${ctx.profile}`)
  await waitScenario(pageA, recalc.simulationId)
  await runtime.waitJob(recalc.jobId)
  state.recalcId = recalc.simulationId

  const firstOrderId = world.orders[ctx.orderKeys[0]]!.orderId
  const secondOrderId = world.orders[ctx.orderKeys[1]]!.orderId
  await selectApplyOrders(pageA, [firstOrderId])
  const firstPreview = await previewApplication(pageA)
  expect(firstPreview.response.status()).toBe(200)
  const firstToken = firstPreview.body!
  await selectApplyOrders(pageA, [secondOrderId])
  await expect(pageA.getByTestId('apply-preview-result')).toHaveCount(0)
  await expect(pageA.getByTestId('apply-confirm')).toHaveCount(0)
  const beforeRefusal = await planSnapshot(runtime.pool, world.sections.A.id)
  const incompatible = await postCsrf(contextA, runtime, `/api/v1/simulations/${recalc.simulationId}/apply`, {
    schemaVersion: 1,
    workOrderIds: [secondOrderId],
    previewToken: firstToken.previewToken,
    reason: 'Sélection différente du jeton E2E-02',
  }, {
    'if-match': `"plan-${firstToken.expectedVersion}"`,
    'idempotency-key': stableUuid(atelierManifest.idNamespace, 'incompatible-selection'),
  })
  expect([409, 422]).toContain(incompatible.status())
  expect(await planSnapshot(runtime.pool, world.sections.A.id)).toEqual(beforeRefusal)
  ctx.record('incompatibleSelection', { status: incompatible.status(), unchanged: true })

  await selectApplyOrders(pageA, [firstOrderId])
  const coherentPreview = await previewApplication(pageA)
  expect(coherentPreview.response.status()).toBe(200)
  const excludedBefore = await activeOperations(ctx, ctx.orderKeys[1])
  const beforeApply = await planSnapshot(runtime.pool, world.sections.A.id)
  await contextB.setOffline(true)
  const applied = await confirmApplication(pageA, 'Application cohérente E2E-02 après recalcul')
  if (applied.response.status() !== 200) throw new Error(`application refusée (${applied.response.status()}): ${await applied.response.text()}`)
  const applyBody = SimulationApplyResponse.parse(await applied.response.json())
  const appliedVersion = beforeApply.current_version! + 1
  expect(applyBody.planVersion).toBe(appliedVersion)
  expect(applyBody.appliedWorkOrderIds).toEqual([firstOrderId])
  await expectVersion(pageA, appliedVersion)

  const replayResponse = await contextA.request.post(applied.request.url(), {
    headers: await replayHeaders(applied.request),
    data: applied.request.postDataJSON() as unknown,
  })
  const replayText = await replayResponse.text()
  expect(replayResponse.status(), replayText).toBe(200)
  const replayBody = SimulationApplyResponse.parse(JSON.parse(replayText))
  expect(replayBody.planVersion).toBe(appliedVersion)
  expect(replayBody.rejoue).toBe(true)
  expect(await planSnapshot(runtime.pool, world.sections.A.id)).toMatchObject({ versions: beforeApply.versions + 1, current_version: appliedVersion })

  await contextB.setOffline(false)
  await expectVersion(pageB, appliedVersion)
  const excludedAfter = await activeOperations(ctx, ctx.orderKeys[1])
  expect(excludedAfter).toEqual(excludedBefore)
  state.currentVersion = appliedVersion
  ctx.record('applyReplayAndReconnect', {
    simulationId: recalc.simulationId,
    appliedVersion,
    appliedOrderId: firstOrderId,
    excludedOrderId: secondOrderId,
    excludedUnchanged: true,
    replayed: replayBody.rejoue,
    versions: beforeApply.versions + 1,
    reconnectWithoutManualReload: true,
  })
  return state
}
