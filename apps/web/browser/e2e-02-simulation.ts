import { expect, type Page } from '@playwright/test'
import { MoveResult, SimulationAccepted, SimulationPreviewResponse } from '@mespa/contracts'

import { createScenario, expectVersion, openPlanning, previewApplication, selectApplyOrders, selectScenarioOrders, waitScenario, moveOperation } from './e2e-02-planning-ui'
import { planSnapshot, postCsrf, type ScenarioContext } from './e2e-02-scenario-types'
import { H, ORIGINE_MS, atelierManifest, iso, stableUuid } from './e2e-02-types'

export interface SimulationRunState {
  baseId: string
  variantId: string
  recalcId?: string
  currentVersion: number
}

async function createRealSimulation(ctx: ScenarioContext, page: Page, label: string): Promise<SimulationAccepted> {
  const orderIds = ctx.orderKeys.map(key => ctx.world.orders[key]!.orderId)
  await selectScenarioOrders(page, orderIds)
  await page.getByTestId('scenario-horizon').fill(String(ctx.profile === 'ATELIER' ? atelierManifest.horizonSeconds : 200 * H))
  const accepted = await createScenario(page, label)
  await waitScenario(page, accepted.simulationId)
  const job = await ctx.runtime.waitJob(accepted.jobId)
  expect(job.decision).toBe('ACCEPTED')
  return accepted
}

async function refuseAdminApply(ctx: ScenarioContext, simulationId: string): Promise<void> {
  const { world, runtime, adminPage, adminContext } = ctx
  await openPlanning(adminPage, runtime, world.sections.A.id, `simulation=${simulationId}`)
  await waitScenario(adminPage, simulationId)
  const orderIds = ctx.orderKeys.map(key => world.orders[key]!.orderId)
  await selectApplyOrders(adminPage, orderIds)
  await expect(adminPage.getByTestId('apply-preview')).toBeDisabled()
  const previewResponse = await postCsrf(adminContext, runtime, `/api/v1/simulations/${simulationId}/preview`, {
    schemaVersion: 1, workOrderIds: orderIds,
  })
  const previewBody = await previewResponse.text()
  expect(previewResponse.status(), previewBody.slice(0, 16_000)).toBe(200)
  const preview = SimulationPreviewResponse.parse(JSON.parse(previewBody))
  const before = await planSnapshot(runtime.pool, world.sections.A.id)
  const applyResponse = await postCsrf(adminContext, runtime, `/api/v1/simulations/${simulationId}/apply`, {
    schemaVersion: 1,
    workOrderIds: orderIds,
    previewToken: preview.previewToken,
    reason: 'Tentative admin sans droit aps.apply E2E-02',
  }, {
    'if-match': `"plan-${preview.expectedVersion}"`,
    'idempotency-key': stableUuid(atelierManifest.idNamespace, 'admin-refused-apply'),
  })
  expect(applyResponse.status()).toBe(403)
  expect(await planSnapshot(runtime.pool, world.sections.A.id)).toEqual(before)
  ctx.record('adminApplyRefused', { previewStatus: previewResponse.status(), applyStatus: applyResponse.status(), unchanged: true })
}

export async function runSimulationVariantAndMove(ctx: ScenarioContext): Promise<SimulationRunState> {
  const { world, runtime, pageA, pageB } = ctx
  const base = await createRealSimulation(ctx, pageA, `Simulation de base E2E-02 ${ctx.profile}`)
  const linked = await runtime.pool.query<{
    input_id: string
    last_worker_id: string | null
    result_worker_id: string | null
    state: string
    decision: string | null
  }>(
    `SELECT s.input_id, j.last_worker_id, sr.worker_id AS result_worker_id, j.state,
       sr.payload->'verification'->>'decision' AS decision
     FROM simulation s JOIN job j ON j.simulation_id = s.id
     LEFT JOIN simulation_result sr ON sr.simulation_id = s.id WHERE s.id = $1`,
    [base.simulationId],
  )
  expect(linked.rows[0]).toMatchObject({
    input_id: base.inputId,
    last_worker_id: runtime.workerId,
    result_worker_id: runtime.workerId,
    state: 'SUCCEEDED',
    decision: 'ACCEPTED',
  })
  ctx.record('realSimulation', {
    simulationId: base.simulationId,
    jobId: base.jobId,
    inputId: base.inputId,
    correlationId: base.correlationId,
    workerId: runtime.workerId,
    workerProcessId: runtime.workerProcessId,
    webProcessId: runtime.webProcessId,
    verification: linked.rows[0]!.decision,
  })
  await refuseAdminApply(ctx, base.simulationId)

  const selectedOperationIds = ctx.orderKeys.flatMap(key => world.orders[key]!.operationIds)
  const breakdown = await runtime.pool.query<{ resource_id: string; start_at: Date; end_at: Date }>(
    `SELECT r.id AS resource_id, psa.start_at, psa.end_at
     FROM plan_segment_active psa
     JOIN resource_slot sl ON sl.id = psa.slot_id
     JOIN resource r ON r.id = sl.resource_id
     WHERE psa.section_id = $1 AND psa.operation_id = ANY($2::uuid[])
       AND NOT EXISTS (SELECT 1 FROM manual_lock ml WHERE ml.operation_id = psa.operation_id AND ml.removed_at IS NULL)
     ORDER BY psa.start_at, psa.operation_id LIMIT 1`,
    [world.sections.A.id, selectedOperationIds],
  )
  expect(breakdown.rows).toHaveLength(1)
  const breakdownStart = breakdown.rows[0]!.start_at.toISOString()
  const breakdownEnd = breakdown.rows[0]!.end_at.toISOString()
  await pageA.getByTestId('scenario-retry').click()
  await pageA.getByTestId('variant-breakdown').click()
  await pageA.getByTestId('hypothesis-label').fill('Panne simulée E2E-02')
  await pageA.getByTestId('hypothesis-detail').fill('Variante de capacité sans mutation du calendrier réel')
  await pageA.getByTestId('hypothesis-resource').selectOption(breakdown.rows[0]!.resource_id)
  await pageA.getByTestId('hypothesis-start').fill(breakdownStart)
  await pageA.getByTestId('hypothesis-end').fill(breakdownEnd)
  const variant = await createRealSimulation(ctx, pageA, `Variante panne E2E-02 ${ctx.profile}`)
  const operationIds = world.orders[ctx.orderKeys[0]]!.operationIds
  let operationId: string | undefined = ctx.profile === 'MICRO' ? operationIds[3] : undefined
  if (ctx.profile === 'ATELIER') {
    const candidate = await runtime.pool.query<{ operation_id: string }>(
      `SELECT psa.operation_id
       FROM plan_segment_active psa
       JOIN work_order_operation o ON o.operation_id = psa.operation_id
       WHERE psa.section_id = $1 AND o.setup_seconds = 0
         AND o.work_order_id <> ALL($2::uuid[])
         AND NOT EXISTS (SELECT 1 FROM work_order_operation successor
           WHERE successor.work_order_id = o.work_order_id AND successor.position > o.position)
         AND NOT EXISTS (SELECT 1 FROM plan_segment_active later
           WHERE later.slot_id = psa.slot_id AND later.operation_id <> psa.operation_id AND later.start_at > psa.start_at)
         AND NOT EXISTS (SELECT 1 FROM manual_lock ml WHERE ml.operation_id = psa.operation_id AND ml.removed_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM work_order_operation_predecessor pred
           WHERE pred.operation_id = o.operation_id AND pred.max_delay_seconds IS NOT NULL)
       ORDER BY psa.start_at DESC, psa.operation_id LIMIT 1`,
      [world.sections.A.id, ctx.orderKeys.map(key => world.orders[key]!.orderId)],
    )
    operationId = candidate.rows[0]?.operation_id
  }
  if (!operationId) throw new Error('ATELIER : aucune opération mobile cohérente trouvée dans la photographie')
  const beforeSegment = await runtime.pool.query<{ slot_id: string; start_at: Date; end_at: Date }>(
    'SELECT slot_id, start_at, end_at FROM plan_segment_active WHERE operation_id = $1',
    [operationId],
  )
  expect(beforeSegment.rows).toHaveLength(1)
  const segmentStart = (beforeSegment.rows[0]!.start_at.getTime() - ORIGINE_MS) / 1000
  const segmentEnd = (beforeSegment.rows[0]!.end_at.getTime() - ORIGINE_MS) / 1000
  await openPlanning(
    pageA,
    runtime,
    world.sections.A.id,
    `simulation=${variant.simulationId}&compare=${base.simulationId},${variant.simulationId}`,
    segmentStart - 6 * H,
    segmentEnd + 6 * H,
  )
  await expect(pageA.getByTestId('scenario-comparison')).toHaveAttribute('data-comparable', 'true')
  await expect(pageA.getByTestId('scenario-indicators')).toBeVisible()
  await expect(pageA.getByTestId('scenario-explanation')).toBeVisible()
  await expectVersion(pageA, ctx.initialVersion)
  ctx.record('breakdownVariant', {
    simulationId: variant.simulationId,
    parentSimulationId: base.simulationId,
    comparable: true,
    activeVersion: ctx.initialVersion,
    resourceId: breakdown.rows[0]!.resource_id,
    startAt: breakdownStart,
    endAt: breakdownEnd,
  })

  const before = await planSnapshot(runtime.pool, world.sections.A.id)
  const latestSegment = await runtime.pool.query<{ end_at: Date | null }>('SELECT max(end_at) AS end_at FROM plan_segment_active')
  if (ctx.profile === 'ATELIER' && !latestSegment.rows[0]!.end_at) throw new Error('ATELIER sans segment pour dériver le déplacement')
  const newStart = ctx.profile === 'MICRO'
    ? iso(95 * H)
    : new Date(latestSegment.rows[0]!.end_at!.getTime() + H * 1000).toISOString()
  const moveResponse = await moveOperation(pageA, operationId, newStart, 'Translation et verrou E2E-02 hors gel', true)
  if (moveResponse.status() !== 200) throw new Error(`déplacement refusé (${moveResponse.status()}): ${await moveResponse.text()}`)
  const moved = MoveResult.parse(await moveResponse.json())
  const versionAfterMove = ctx.initialVersion + 1
  expect(moved.planVersion).toBe(versionAfterMove)
  await Promise.all([expectVersion(pageA, versionAfterMove), expectVersion(pageB, versionAfterMove)])
  const afterSegment = await runtime.pool.query<{ slot_id: string; start_at: Date; end_at: Date }>(
    'SELECT slot_id, start_at, end_at FROM plan_segment_active WHERE operation_id = $1',
    [operationId],
  )
  expect(afterSegment.rows[0]!.slot_id).toBe(beforeSegment.rows[0]!.slot_id)
  expect(afterSegment.rows[0]!.end_at.getTime() - afterSegment.rows[0]!.start_at.getTime()).toBe(
    beforeSegment.rows[0]!.end_at.getTime() - beforeSegment.rows[0]!.start_at.getTime(),
  )
  expect(afterSegment.rows[0]!.start_at.toISOString()).toBe(newStart)
  const afterMove = await planSnapshot(runtime.pool, world.sections.A.id)
  expect(afterMove.locks).toBe(before.locks + 1)
  ctx.record('moveAndSse', { operationId, from: beforeSegment.rows[0]!.start_at, to: newStart, version: versionAfterMove, lockAdded: true })

  await openPlanning(pageB, runtime, world.sections.A.id, `simulation=${base.simulationId}`)
  await waitScenario(pageB, base.simulationId)
  await selectApplyOrders(pageB, [world.orders[ctx.orderKeys[0]]!.orderId])
  const stalePreview = await previewApplication(pageB)
  expect(stalePreview.response.status()).toBeGreaterThanOrEqual(400)
  expect(await planSnapshot(runtime.pool, world.sections.A.id)).toEqual(afterMove)
  ctx.record('staleScenarioConflict', { status: stalePreview.response.status(), versionUnchanged: afterMove.current_version })
  return { baseId: base.simulationId, variantId: variant.simulationId, currentVersion: versionAfterMove }
}
