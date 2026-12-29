import { expect } from '@playwright/test'

import { Authenticator } from './e2e-02-ui'
import { createScenario, expectVersion, openPlanning, restoreVersion, selectScenarioOrders, waitScenario } from './e2e-02-planning-ui'
import { planSnapshot, postCsrf, versionRows, type ScenarioContext } from './e2e-02-scenario-types'
import type { SimulationRunState } from './e2e-02-simulation'
import { H, atelierManifest, iso, stableUuid } from './e2e-02-types'

async function persistentIds(ctx: ScenarioContext) {
  const sectionId = ctx.world.sections.A.id
  const [versions, locks, results] = await Promise.all([
    ctx.runtime.pool.query<{ id: string }>('SELECT id FROM plan_version WHERE section_id = $1 ORDER BY version', [sectionId]),
    ctx.runtime.pool.query<{ id: string }>('SELECT id FROM manual_lock WHERE section_id = $1 AND removed_at IS NULL ORDER BY id', [sectionId]),
    ctx.runtime.pool.query<{ id: string }>('SELECT sr.id FROM simulation_result sr JOIN simulation s ON s.id = sr.simulation_id WHERE s.section_id = $1 ORDER BY sr.id', [sectionId]),
  ])
  return {
    versions: versions.rows.map(row => row.id),
    locks: locks.rows.map(row => row.id),
    results: results.rows.map(row => row.id),
  }
}

export async function restartRestoreAndCheckScope(ctx: ScenarioContext, state: SimulationRunState): Promise<void> {
  const { world, runtime, pageA, pageB, contextA, contextB } = ctx
  const sectionA = world.sections.A.id
  const before = await planSnapshot(runtime.pool, sectionA)
  const idsBefore = await persistentIds(ctx)
  const oldWorkerProcessId = runtime.workerProcessId
  const oldWebProcessId = runtime.webProcessId
  const heartbeatsBefore = await runtime.pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM worker_heartbeat WHERE worker_id = $1',
    [runtime.workerId],
  )
  await runtime.restartAll()
  const heartbeatsAfter = await runtime.pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM worker_heartbeat WHERE worker_id = $1',
    [runtime.workerId],
  )
  await Promise.all([expectVersion(pageA, state.currentVersion), expectVersion(pageB, state.currentVersion)])
  expect(await planSnapshot(runtime.pool, sectionA)).toEqual(before)
  expect(await persistentIds(ctx)).toEqual(idsBefore)
  expect(heartbeatsAfter.rows[0]!.count).toBeGreaterThan(heartbeatsBefore.rows[0]!.count)
  ctx.record('processRestart', {
    before: before.current_version,
    after: state.currentVersion,
    versionsPreserved: idsBefore.versions.length,
    locksPreserved: idsBefore.locks.length,
    resultsPreserved: idsBefore.results.length,
    oldWorkerProcessId,
    oldWebProcessId,
    newWorkerProcessId: runtime.workerProcessId,
    newWebProcessId: runtime.webProcessId,
    heartbeatsBefore: heartbeatsBefore.rows[0]!.count,
    heartbeatsAfter: heartbeatsAfter.rows[0]!.count,
  })

  const versions = await versionRows(runtime.pool, sectionA)
  const target = versions[versions.length - 2]!
  const restored = await restoreVersion(pageA, target.id, 'Restauration compatible E2E-02 après redémarrage')
  expect(restored.preview.status()).toBe(202)
  expect(restored.confirm.status()).toBe(200)
  state.currentVersion += 1
  await Promise.all([expectVersion(pageA, state.currentVersion), expectVersion(pageB, state.currentVersion)])
  const versionsAfterRestore = await versionRows(runtime.pool, sectionA)
  expect(versionsAfterRestore).toHaveLength(versions.length + 1)
  expect(versionsAfterRestore.slice(0, -1).map(row => row.id)).toEqual(versions.map(row => row.id))
  ctx.record('restore', { targetVersion: target.version, createdVersion: state.currentVersion, historyPreserved: true })

  const readerContext = await contextA.browser()!.newContext({ locale: 'fr-FR', timezoneId: 'Europe/Paris' })
  const secondContext = await contextB.browser()!.newContext({ locale: 'fr-FR', timezoneId: 'Europe/Paris' })
  try {
    const readerPage = await readerContext.newPage()
    const secondPage = await secondContext.newPage()
    readerPage.on('pageerror', error => ctx.errors.push(error.message))
    secondPage.on('pageerror', error => ctx.errors.push(error.message))
    const auth = new Authenticator(runtime)
    expect(await auth.login(readerPage, 'lecteur-e2e@example.invalid')).toBe(world.readerId)
    await openPlanning(readerPage, runtime, sectionA, `simulation=${state.recalcId}&compare=${state.baseId},${state.recalcId}`)
    await waitScenario(readerPage, state.recalcId!)
    await expect(readerPage.getByTestId('scenario-submit')).toBeDisabled()
    await expect(readerPage.getByTestId('apply-preview')).toBeDisabled()
    await expect(readerPage.getByTestId('restore-preview')).toBeDisabled()
    const beforeReaderWrite = await planSnapshot(runtime.pool, sectionA)
    const readerWrite = await postCsrf(readerContext, runtime, `/api/v1/operations/${world.orders[ctx.orderKeys[0]]!.operationIds[0]}/move`, {
      schemaVersion: 1,
      startAt: iso(30 * H),
      lock: false,
      reason: 'Écriture lecteur interdite E2E-02',
    }, {
      'if-match': `"plan-${state.currentVersion}"`,
      'idempotency-key': stableUuid(atelierManifest.idNamespace, 'reader-refused-move'),
    })
    expect(readerWrite.status()).toBe(403)
    expect(await planSnapshot(runtime.pool, sectionA)).toEqual(beforeReaderWrite)
    const readerCrossSection = await readerContext.request.get(`${runtime.baseURL}/api/v1/sections/${world.sections.B.id}/plan`)
    const schedulerCrossSection = await contextA.request.get(`${runtime.baseURL}/api/v1/sections/${world.sections.B.id}/plan`)
    expect(readerCrossSection.status()).toBe(403)
    expect(schedulerCrossSection.status()).toBe(403)

    expect(await auth.login(secondPage, 'ordonnanceur-c-e2e@example.invalid')).toBe(world.schedulerCId)
    await openPlanning(secondPage, runtime, world.sections.B.id)
    const secondOrder = world.orders[ctx.secondSectionOrderKey]!
    await selectScenarioOrders(secondPage, [secondOrder.orderId])
    await secondPage.getByTestId('scenario-horizon').fill(String(ctx.profile === 'ATELIER' ? atelierManifest.horizonSeconds : 200 * H))
    const secondSimulation = await createScenario(secondPage, `Seconde section E2E-02 ${ctx.profile}`)
    await waitScenario(secondPage, secondSimulation.simulationId)
    await runtime.waitJob(secondSimulation.jobId)
    const secondInput = await runtime.pool.query<{ section_id: string; operations: { orderId: string }[] }>(
      `SELECT s.section_id, si.payload->'operations' AS operations FROM simulation s
       JOIN simulation_input si ON si.id = s.input_id WHERE s.id = $1`,
      [secondSimulation.simulationId],
    )
    const allowedOrderIds = new Set(Object.values(world.orders).filter(order => order.sectionKey === 'B').map(order => order.orderId))
    expect(secondInput.rows[0]!.section_id).toBe(world.sections.B.id)
    expect(secondInput.rows[0]!.operations.length).toBeGreaterThan(0)
    expect(secondInput.rows[0]!.operations.every(operation => allowedOrderIds.has(operation.orderId))).toBe(true)
    expect(await planSnapshot(runtime.pool, sectionA)).toEqual(beforeReaderWrite)
    ctx.record('readerAndSecondSection', {
      readerWriteStatus: readerWrite.status(),
      readerCrossSectionStatus: readerCrossSection.status(),
      schedulerCrossSectionStatus: schedulerCrossSection.status(),
      secondSimulationId: secondSimulation.simulationId,
      secondSection: secondInput.rows[0]!.section_id,
      outsideOperations: 0,
      sectionAUnchanged: true,
    })
  } finally {
    await readerContext.close()
    await secondContext.close()
  }
  expect(ctx.errors).toEqual([])
}
