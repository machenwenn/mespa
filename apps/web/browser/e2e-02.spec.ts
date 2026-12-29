import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { chromium, firefox, expect, test, type Browser } from '@playwright/test'

import { createBasicScenario } from './e2e-02-admin-setup'
import { recalculateApplyAndReplay } from './e2e-02-apply'
import { prepareInitialPlan, verifyInitialGantt } from './e2e-02-initial-gantt'
import { runAtelierInterruption } from './e2e-02-interruption'
import { prepareMainRoutingAndOrders } from './e2e-02-main-routing'
import { restartRestoreAndCheckScope } from './e2e-02-recovery'
import { E2ERuntime } from './e2e-02-runtime'
import type { ScenarioContext } from './e2e-02-scenario-types'
import { runSimulationVariantAndMove } from './e2e-02-simulation'

const profile = process.env.MESPA_E2E_PROFILE === 'ATELIER' ? 'ATELIER' : 'MICRO'
const measures: Record<string, unknown> = {
  mission: 'MES-029',
  case: 'E2E-02',
  profile,
  seed: 42,
  origin: '2027-01-11T00:00:00.000Z',
  timezone: 'Europe/Paris',
  commit: process.env.MESPA_TEST_COMMIT ?? 'working-tree',
  status: 'running',
  skipped: 0,
  checks: {},
}
const record = (key: string, value: unknown): void => {
  ;(measures.checks as Record<string, unknown>)[key] = value
}

let runtime: E2ERuntime | undefined
let browserA: Browser | undefined
let browserB: Browser | undefined

test.beforeAll(async () => {
  runtime = new E2ERuntime()
  await Promise.all([runtime.startWeb(), runtime.startWorker()])
  ;[browserA, browserB] = await Promise.all([chromium.launch({ headless: true }), firefox.launch({ headless: true })])
  measures.browsers = { chromium: browserA.version(), firefox: browserB.version() }
  measures.environment = {
    node: process.version,
    python: process.env.MESPA_PYTHON,
    postgresql: (await runtime.pool.query<{ server_version: string }>('SHOW server_version')).rows[0]!.server_version,
  }
})

test.afterAll(async () => {
  await Promise.all([browserA?.close(), browserB?.close()])
  await runtime?.close()
  measures.status = measures.status === 'running' ? 'failed' : measures.status
  const target = process.env.MESPA_E2E_MEASURES_PATH ?? 'test-results/e2e-02-measures.json'
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, `${JSON.stringify(measures, null, 2)}\n`, { mode: 0o600 })
})

async function runScenario(): Promise<ScenarioContext> {
  if (!runtime || !browserA || !browserB) throw new Error('runtime E2E non initialisé')
  const ctx = await createBasicScenario(runtime, browserA, browserB, profile, record)
  try {
    await prepareMainRoutingAndOrders(ctx)
    await prepareInitialPlan(ctx)
    await verifyInitialGantt(ctx)
    const state = await runSimulationVariantAndMove(ctx)
    await recalculateApplyAndReplay(ctx, state)
    await restartRestoreAndCheckScope(ctx, state)
    return ctx
  } finally {
    await Promise.all([ctx.adminContext.close(), ctx.contextA.close(), ctx.contextB.close()])
  }
}

if (profile === 'MICRO') {
  test('E2E-02 · MICRO · deux navigateurs, calcul, conflit, reprise et restauration', async () => {
    await runScenario()
    measures.status = 'passed'
  })
} else {
  test('E2E-02 · ATELIER · parcours complet et interruption CP-SAT sur 100 OF', async () => {
    const ctx = await runScenario()
    await runAtelierInterruption(ctx)
    measures.status = 'passed'
    expect(ctx.errors).toEqual([])
  })
}
