import { expect } from '@playwright/test'

import { commandBase } from './e2e-02-fixtures'
import { independentCardinalities } from './e2e-02-orders'
import { engageAtelierInitialPlan } from './e2e-02-planning'
import { assignOperation, expectVersion, openPlanning } from './e2e-02-planning-ui'
import type { ScenarioContext } from './e2e-02-scenario-types'
import { H, atelierManifest, iso } from './e2e-02-types'
import { ajouterExceptionCalendrierAdmin } from '@mespa/persistence'

export async function prepareInitialPlan(ctx: ScenarioContext): Promise<void> {
  const { world, profile, runtime } = ctx
  if (profile === 'ATELIER') {
    const initial = await engageAtelierInitialPlan(runtime.pool, world)
    expect(initial.segments).toHaveLength(500)
    expect(initial.locks).toBe(15)
    ctx.initialVersion = 1
    const cardinalities = await independentCardinalities(runtime.pool, world)
    expect(cardinalities).toEqual({
      sections: 2, machines: 12, orders: 100, operations: 500,
      urgent: 10, maintenances: 5, locks: 15, segments: 500,
    })
    ctx.record('atelierCardinalities', cardinalities)
    return
  }
  const maintenance = atelierManifest.maintenances[0]!
  await ajouterExceptionCalendrierAdmin(runtime.pool, commandBase(world, world.adminId, 'maintenance:MICRO', maintenance.label), {
    schemaVersion: 1,
    kind: 'calendar.exception',
    reason: maintenance.label,
    calendarId: world.machines['A-M2']!.calendarId,
    exception: { kind: 'maintenance', startAt: maintenance.startAt, endAt: maintenance.endAt, label: maintenance.label },
  })
  await openPlanning(ctx.pageA, runtime, world.sections.A.id)
  await expectVersion(ctx.pageA, 0)
  const routing = atelierManifest.routings.find(candidate => candidate.key === 'A-GAM-4')!
  const assignments = [
    { orderKey: 'OF-1', starts: [80, 83, 89, 91], count: 4 },
    { orderKey: 'OF-MICRO-2', starts: [100, 103, 109], count: 3 },
  ]
  let version = 0
  for (const assignment of assignments) {
    const order = world.orders[assignment.orderKey]!
    for (let index = 0; index < assignment.count; index += 1) {
      const response = await assignOperation(
        ctx.pageA,
        order.operationIds[index]!,
        routing.steps[index]!.code,
        order.reference,
        world.machines['A-M1']!.slotId,
        iso(assignment.starts[index]! * H),
        `Affectation initiale ${order.reference} ${routing.steps[index]!.code}`,
      )
      if (response.status() !== 200) throw new Error(`affectation refusée (${response.status()}): ${await response.text()}`)
      version += 1
      await expectVersion(ctx.pageA, version)
    }
  }
  ctx.initialVersion = version
  ctx.record('microInitialAssignments', { version, unplacedOperationId: world.orders['OF-MICRO-2']!.operationIds[3] })
}

export async function verifyInitialGantt(ctx: ScenarioContext): Promise<void> {
  const { world, runtime, profile } = ctx
  await Promise.all([
    openPlanning(ctx.pageA, runtime, world.sections.A.id),
    openPlanning(ctx.pageB, runtime, world.sections.A.id),
  ])
  await Promise.all([expectVersion(ctx.pageA, ctx.initialVersion), expectVersion(ctx.pageB, ctx.initialVersion)])
  await expect(ctx.pageA.getByTestId('window-from')).toHaveValue(iso(48 * H))
  await expect(ctx.pageA.getByTestId('window-to')).toHaveValue(iso(120 * H))
  await expect(ctx.pageA.getByText('Charge machine et effectifs agrégés', { exact: true })).toBeVisible()
  const unplaced = await ctx.pageA.getByTestId('unplaced-list').locator('li').count()
  expect(unplaced).toBe(profile === 'MICRO' ? 1 : 0)
  const response = await ctx.contextA.request.get(
    `${runtime.baseURL}/api/v1/sections/${world.sections.A.id}/plan?from=${encodeURIComponent(iso(0))}&to=${encodeURIComponent(iso(atelierManifest.horizonSeconds))}`,
  )
  expect(response.status()).toBe(200)
  const projection = await response.json() as {
    version: number
    resources: { exceptions: { kind: string; label: string }[] }[]
    workforceCurve: { poolCode: string; available: number | null }[]
  }
  expect(projection.version).toBe(ctx.initialVersion)
  const maintenances = projection.resources.flatMap(resource => resource.exceptions).filter(exception => exception.kind === 'maintenance')
  const expectedMaintenances = profile === 'ATELIER'
    ? atelierManifest.maintenances.filter(maintenance => atelierManifest.machines.find(machine => machine.key === maintenance.machineKey)!.sectionKey === 'A').length
    : 1
  expect(maintenances).toHaveLength(expectedMaintenances)
  const capacities = new Set(projection.workforceCurve.filter(interval => interval.poolCode === 'P1').map(interval => interval.available))
  expect(capacities).toEqual(new Set([8, 5, 2]))
  const maintenance = atelierManifest.maintenances[0]!
  await ctx.pageA.getByTestId('window-from').fill(new Date(Date.parse(maintenance.startAt) - H * 1000).toISOString())
  await ctx.pageA.getByTestId('window-to').fill(new Date(Date.parse(maintenance.endAt) + H * 1000).toISOString())
  const maintenanceResponse = ctx.pageA.waitForResponse(candidate => candidate.url().includes(`/api/v1/sections/${world.sections.A.id}/plan`) && candidate.request().method() === 'GET')
  await ctx.pageA.getByRole('button', { name: 'Appliquer la période' }).click()
  expect((await maintenanceResponse).status()).toBe(200)
  await expect(ctx.pageA.locator('.gantt-exception.maintenance').first()).toBeVisible()
  ctx.record('initialGantt', { version: projection.version, unplaced, maintenances: maintenances.length, capacities: [...capacities] })
  await openPlanning(ctx.pageA, runtime, world.sections.A.id)
  if (profile === 'MICRO') {
    const order = world.orders['OF-MICRO-2']!
    const response = await assignOperation(
      ctx.pageA,
      order.operationIds[3]!,
      'OP-40',
      order.reference,
      world.machines['A-M1']!.slotId,
      iso(111 * H),
      'Complétion du plan MICRO après contrôle de la liste non placée',
    )
    if (response.status() !== 200) throw new Error(`complétion MICRO refusée (${response.status()}): ${await response.text()}`)
    ctx.initialVersion += 1
    await expectVersion(ctx.pageA, ctx.initialVersion)
    await expect(ctx.pageA.getByTestId('unplaced-list').locator('li')).toHaveCount(0)
    const completed = await runtime.pool.query<{ segments: number }>(
      'SELECT count(*)::int AS segments FROM plan_segment_active WHERE section_id = $1',
      [world.sections.A.id],
    )
    expect(completed.rows[0]!.segments).toBe(8)
    ctx.record('microPlanCompleted', { version: ctx.initialVersion, segments: completed.rows[0]!.segments, unplaced: 0 })
  }
}
