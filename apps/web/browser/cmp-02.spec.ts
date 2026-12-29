import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, platform } from 'node:os'
import { fileURLToPath } from 'node:url'

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { SimulationAccepted, initialSchedulingProfile } from '@mespa/contracts'
import { lireResultatScenario } from '@mespa/domain'
import {
  ajouterExceptionCalendrierAdmin,
  affecterCalendrierAdmin,
  affecterOperationInitiale,
  construirePhotographieDansTransaction,
  contexteDomainDepuisPhotographie,
  creerCalendrierAdmin,
  creerPoolEffectif,
  creerSessionAuth,
  declarerEffectif,
  enTransaction,
} from '@mespa/persistence'
import pg from 'pg'

import { resoudre } from '../../../solver/adapter/src/index.js'
import { traiterProchainJob, type WorkerResolver } from '../../worker/src/jobs.js'
import {
  H,
  ORIGINE_MS,
  createFixtureWorld,
  createOrder,
  createRouting,
  engageFixture,
  iso,
  instant,
  operationFixture,
  type FixtureWorld,
} from './gantt-fixtures'

const APP_ROOT = fileURLToPath(new URL('../', import.meta.url))
const NEXT_BIN = fileURLToPath(new URL('../node_modules/next/dist/bin/next', import.meta.url))
const CAPTURES = fileURLToPath(new URL('../../../docs/recette/MES-028-captures/', import.meta.url))
const MEASURES = fileURLToPath(new URL('../../../docs/recette/MES-028-mesures.json', import.meta.url))
const BASE_URL = 'http://localhost:53028'
const PORT = '53028'

function requiredSessionSecret(): string {
  const secret = process.env.MESPA_SESSION_SECRET
  if (!secret || secret.length < 32) throw new Error('MESPA_SESSION_SECRET (32 caractères minimum) est requis')
  return secret
}

const SESSION_SECRET = requiredSessionSecret()
let pool: pg.Pool
let server: ChildProcess | undefined
let serverLogs = ''
let browserVersion = ''
const measures: Record<string, unknown> = {
  mission: 'MES-028',
  case: 'CMP-02',
  origin: new Date(ORIGINE_MS).toISOString(),
  timezone: 'Europe/Paris',
  commit: process.env.MESPA_TEST_COMMIT ?? 'working-tree',
  checks: {},
}

function record(key: string, value: unknown): void {
  ;(measures.checks as Record<string, unknown>)[key] = value
}

async function startServer(): Promise<void> {
  serverLogs = ''
  server = spawn(process.execPath, [NEXT_BIN, 'start', '--port', PORT, '--hostname', '127.0.0.1'], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      MESPA_SESSION_SECRET: SESSION_SECRET,
      MESPA_BROWSER_ALLOW_RESET: '1',
      MESPA_TEST_REFERENCE_DATE: iso(0),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout?.on('data', chunk => { serverLogs += String(chunk).slice(-6000) })
  server.stderr?.on('data', chunk => { serverLogs += String(chunk).slice(-6000) })
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null || server.signalCode !== null) throw new Error(`Serveur Next arrêté: ${serverLogs}`)
    try {
      const response = await fetch(`${BASE_URL}/api/health`)
      if (response.ok) return
    } catch {
      await new Promise(resolve => setTimeout(resolve, 250))
      continue
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`Serveur Next indisponible: ${serverLogs}`)
}

async function stopServer(): Promise<void> {
  if (!server || server.exitCode !== null || server.signalCode !== null) return
  const current = server
  const exited = once(current, 'exit')
  current.kill('SIGTERM')
  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    exited,
    new Promise(resolve => {
      timer = setTimeout(resolve, 5000)
      timer.unref()
    }),
  ])
  if (timer) clearTimeout(timer)
  if (current.exitCode === null && current.signalCode === null) {
    current.kill('SIGKILL')
    await once(current, 'exit')
  }
  server = undefined
}

test.beforeAll(async () => {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl || process.env.MESPA_BROWSER_ALLOW_RESET !== '1') {
    throw new Error('DATABASE_URL et MESPA_BROWSER_ALLOW_RESET=1 sont requis sur une base jetable')
  }
  const url = new URL(databaseUrl)
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname) || !url.pathname.endsWith('_browser')) {
    throw new Error('La recette CMP-02 exige une base loopback se terminant par _browser')
  }
  pool = new pg.Pool({ connectionString: databaseUrl, max: 10 })
  await pool.query('TRUNCATE site CASCADE')
  await pool.query('TRUNCATE mespa_user CASCADE')
  mkdirSync(CAPTURES, { recursive: true })
  await startServer()
})

test.afterAll(async () => {
  const postgresql = pool ? (await pool.query<{ server_version: string }>('SHOW server_version')).rows[0]?.server_version : 'non mesurée'
  measures.environment = {
    node: process.version,
    platform: `${platform()} ${process.arch}`,
    cpu: cpus()[0]?.model ?? 'inconnu',
    chromium: browserVersion,
    postgresql,
    python: process.env.MESPA_PYTHON ?? 'non défini',
  }
  writeFileSync(MEASURES, `${JSON.stringify(measures, null, 2)}\n`)
  await stopServer()
  await pool?.end()
})

async function authenticatedContext(browser: Browser, userId: string): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    locale: 'fr-FR',
    timezoneId: 'Europe/Paris',
  })
  const session = await creerSessionAuth(pool, {
    userId,
    secret: SESSION_SECRET,
    purpose: 'session',
    ttlSeconds: 3600,
  })
  await context.addCookies([{
    name: 'mespa_session',
    value: session.token,
    domain: 'localhost',
    path: '/',
    httpOnly: true,
    sameSite: 'Strict',
  }])
  return context
}

async function openPlanning(page: Page, world: FixtureWorld, scenarioQuery = ''): Promise<void> {
  const query = `from=${encodeURIComponent(iso(72 * H))}&to=${encodeURIComponent(iso(120 * H))}${scenarioQuery}`
  await page.goto(`${BASE_URL}/planning/${world.sectionId}?${query}`)
  await expect(page.getByTestId('gantt-root')).toHaveAttribute('data-csrf-ready', 'true')
  await expect(page.getByTestId('gantt-root')).not.toHaveAttribute('data-loaded-version', 'none', { timeout: 120_000 })
  await expect(page.getByTestId('scenario-console')).toBeVisible()
  await expect(page.getByTestId('scenario-parameters')).toBeVisible()
  await expect(page.getByTestId('scenario-submit')).toBeVisible()
  await page.getByTestId('scenario-horizon').fill(String(200 * H))
  await expect(page.getByTestId('scenario-error')).toHaveCount(0)
}

async function createScenario(page: Page, label: string): Promise<SimulationAccepted> {
  await page.getByTestId('scenario-label').fill(label)
  const waiting = page.waitForResponse(response =>
    response.url().endsWith('/api/v1/simulations') && response.request().method() === 'POST')
  await page.getByTestId('scenario-submit').click()
  const response = await waiting
  if (response.status() !== 202) throw new Error(`Création refusée (${response.status()}): ${await response.text()}`)
  const accepted = SimulationAccepted.parse(await response.json())
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-job-state', 'QUEUED')
  return accepted
}

async function createUser(client: pg.PoolClient, siteId: string, role: string): Promise<string> {
  const user = await client.query<{ id: string }>(
    `INSERT INTO mespa_user (email, display_name, password_hash)
     VALUES ($1, $2, 'hash-fictif') RETURNING id`,
    [`cmp-browser-${crypto.randomUUID()}@example.invalid`, `Utilisateur ${role} CMP-02`],
  )
  const userId = user.rows[0]!.id
  const scope = await client.query<{ id: string }>(
    `INSERT INTO scope (kind, ref_id) VALUES ('site', $1)
     ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
    [siteId],
  )
  await client.query(
    'INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, $2, $3)',
    [userId, role, scope.rows[0]!.id],
  )
  return userId
}

async function createCmpFixture() {
  const world = await createFixtureWorld(pool, 2)
  const profile = initialSchedulingProfile('PROFIL-CMP-02')
  const profileRow = await pool.query<{ id: string }>(
    `INSERT INTO scheduling_profile (
       section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
     ) VALUES ($1, $2, 1, $3, $4, $5, $6) RETURNING id`,
    [
      world.sectionId,
      profile.code,
      JSON.stringify(profile.priorities),
      JSON.stringify(profile.objective),
      profile.zones.frozenUntilSeconds,
      profile.zones.limitedUntilSeconds,
    ],
  )
  const adminId = await enTransaction(pool, client => createUser(client, world.siteId, 'admin'))
  const readerId = await enTransaction(pool, client => createUser(client, world.siteId, 'lecteur'))
  const routing = await createRouting(pool, world, [{
    code: 'OP-CMP-02',
    durationSeconds: H,
    slotIds: world.slotIds,
    interruptible: false,
  }])
  const orderA = await createOrder(pool, world, routing, 'OF-CMP-02-A')
  const orderB = await createOrder(pool, world, routing, 'OF-CMP-02-B')
  await pool.query('UPDATE work_order SET due_at = $2 WHERE id = ANY($1::uuid[])', [[orderA.orderId, orderB.orderId], instant(81 * H)])
  const operations = [orderA, orderB].map((order, index) => ({
    ...operationFixture(order.operationIds[0]!, order.orderId, 'OP-CMP-02', H, world.slotIds),
    dueSeconds: 81 * H,
    interruptible: false,
    code: index === 0 ? 'OP-A' : 'OP-B',
  }))
  await engageFixture(pool, world, operations, [
    { operationId: orderA.operationIds[0]!, slotId: world.slotIds[0]!, start: 80 * H, end: 81 * H },
    { operationId: orderB.operationIds[0]!, slotId: world.slotIds[0]!, start: 81 * H, end: 82 * H },
  ])
  return {
    world,
    adminId,
    readerId,
    profileId: profileRow.rows[0]!.id,
    orderA,
    orderB,
    operations,
  }
}

async function activePlan(version: number) {
  const result = await pool.query<{ segment_count: number; slot_count: number }>(
    `SELECT COUNT(*)::int AS segment_count, COUNT(DISTINCT ps.slot_id)::int AS slot_count
     FROM plan_segment ps
     JOIN plan_version pv ON pv.id = ps.version_id
     WHERE pv.version = $1`,
    [version],
  )
  return result.rows[0]!
}

test('CMP-02 · paramétrage, calculs réels, comparaison, application, reliquat et restauration', async ({ browser }) => {
  test.setTimeout(300_000)
  browserVersion = browser.version()
  const fixture = await createCmpFixture()
  const { world, orderA, orderB, operations } = fixture
  const errors: string[] = []

  const adminContext = await authenticatedContext(browser, fixture.adminId)
  const adminPage = await adminContext.newPage()
  adminPage.on('pageerror', error => errors.push(error.message))
  await openPlanning(adminPage, world)
  await expect(adminPage.getByTestId('profile-frozen')).toHaveValue(String(86400))
  await expect(adminPage.getByTestId('profile-limited')).toHaveValue(String(259200))
  const profilePreviewResponse = adminPage.waitForResponse(response => response.url().endsWith('/api/v1/sections/' + world.sectionId + '/profiles/preview'))
  await adminPage.getByTestId('profile-preview').click()
  expect((await profilePreviewResponse).status()).toBe(200)
  await expect(adminPage.getByTestId('profile-preview-result')).toBeVisible()
  await adminPage.getByTestId('profile-frozen').fill(String(12 * H))
  await adminPage.getByTestId('profile-limited').fill(String(48 * H))
  await adminPage.getByTestId('profile-reason').fill('Zones CMP-02 navigateur')
  const publishResponse = adminPage.waitForResponse(response => response.url().endsWith(`/api/v1/sections/${world.sectionId}/profiles`) && response.request().method() === 'POST')
  await adminPage.getByTestId('profile-publish').click()
  expect((await publishResponse).status()).toBe(201)
  await expect(adminPage.getByTestId('scenario-notice')).toContainText('Nouvelle version de profil')
  await expect(adminPage.getByTestId('profile-frozen')).toHaveValue(String(12 * H))
  await adminPage.screenshot({ path: `${CAPTURES}/01-parametrage.png`, fullPage: true })
  record('profile', { preview: true, publishedVersion: 2, frozenSeconds: 12 * H, limitedSeconds: 48 * H })
  await adminContext.close()

  const context = await authenticatedContext(browser, world.userA)
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await openPlanning(page, world)
  await expect(page.getByTestId('profile-frozen')).toHaveValue(String(12 * H))
  const variantA = await createScenario(page, 'Variante A CMP-02')
  await page.getByTestId('scenario-retry').click()
  await expect(page.getByTestId('scenario-parameters')).toContainText(variantA.simulationId)
  await page.getByTestId('variant-urgency').click()
  await page.getByTestId('hypothesis-label').fill('Urgence OF B')
  await page.getByTestId('hypothesis-detail').fill('Hypothèse de priorité, non réalisée dans le plan engagé')
  await page.getByTestId('hypothesis-order').selectOption(orderB.orderId)
  await page.getByTestId('hypothesis-weight').fill('5')
  await page.getByTestId('hypothesis-valid-until').fill(iso(100 * H))
  const variantB = await createScenario(page, 'Variante B urgence CMP-02')
  expect(variantB.simulationId).not.toBe(variantA.simulationId)

  for (const [index, accepted] of [variantA, variantB].entries()) {
    const issue = await traiterProchainJob(pool, `worker-cmp-02-browser-${index}`, {
      pythonPath: process.env.MESPA_PYTHON,
      now: () => instant(0),
    })
    expect(issue).toEqual({ jobId: accepted.jobId, issue: 'succeeded' })
  }
  await page.getByTestId(`follow-${variantA.simulationId}`).click()
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-job-state', 'SUCCEEDED')
  await page.getByTestId(`follow-${variantB.simulationId}`).click()
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-job-state', 'SUCCEEDED')
  await expect(page.getByTestId('scenario-comparison')).toHaveAttribute('data-comparable', 'true')
  await expect(page.getByTestId('scenario-indicators')).toBeVisible()
  await expect(page.getByTestId('scenario-explanation')).toBeVisible()
  await expect(page.locator(`tr[data-scenario-id="${variantB.simulationId}"]`)).toContainText(variantA.simulationId)
  record('jobs', {
    variantA: { simulationId: variantA.simulationId, jobId: variantA.jobId, state: 'SUCCEEDED' },
    variantB: { simulationId: variantB.simulationId, jobId: variantB.jobId, state: 'SUCCEEDED', parentSimulationId: variantA.simulationId },
    progress: null,
  })

  const scenarioQuery = `&simulation=${variantB.simulationId}&compare=${variantA.simulationId},${variantB.simulationId}`
  await openPlanning(page, world, scenarioQuery)
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-job-state', 'SUCCEEDED')
  await expect(page.getByTestId('scenario-comparison')).toHaveAttribute('data-comparable', 'true')
  const comparison = page.getByTestId('scenario-comparison')
  const grids = comparison.getByRole('grid')
  await expect(grids).toHaveCount(3)
  const widthBefore = await grids.first().locator('.gantt-canvas').evaluate(element => element.getBoundingClientRect().width)
  await page.getByTestId('comparison-zoom').selectOption('hour')
  await expect.poll(() => grids.first().locator('.gantt-canvas').evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(widthBefore)
  const widths = await comparison.locator('.gantt-canvas').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width))
  expect(new Set(widths).size).toBe(1)
  await page.getByTestId('comparison-zoom').selectOption('week')
  await grids.first().evaluate(element => { element.scrollLeft = 500 })
  await expect.poll(() => grids.nth(1).evaluate(element => element.scrollLeft)).toBe(500)
  await expect.poll(() => grids.nth(2).evaluate(element => element.scrollLeft)).toBe(500)
  await grids.first().evaluate(element => { element.scrollLeft = 0 })
  await expect.poll(() => grids.nth(1).evaluate(element => element.scrollLeft)).toBe(0)
  await page.getByTestId('comparison-filter').fill('OF-CMP-02-A')
  for (let index = 0; index < 3; index += 1) {
    await expect(grids.nth(index).locator(`[data-operation-id="${orderB.operationIds[0]}"]`)).toHaveCount(0)
  }
  await expect(grids.first().locator(`[data-operation-id="${orderA.operationIds[0]}"]`)).not.toHaveCount(0)
  await page.getByTestId('comparison-filter').fill('')
  await page.getByTestId('differences-only').check()
  await expect(comparison).toContainText('Différences par opération')
  const sourceRow = comparison.locator('tr[data-difference-status]').first()
  const sourceOrderId = await sourceRow.getAttribute('data-order-id')
  const sourceReference = sourceOrderId === orderA.orderId ? 'OF-CMP-02-A' : 'OF-CMP-02-B'
  await sourceRow.getByRole('button', { name: 'Retour à l’OF source' }).click()
  await expect(page.locator('section[aria-labelledby="detail-operation"]')).toContainText(sourceReference)
  await page.screenshot({ path: `${CAPTURES}/02-comparaison.png`, fullPage: true })
  record('reload', { urlPersisted: true, comparable: true, differencesOnly: true, synchronizedZoomWidths: widths, synchronizedScrollLeft: 500, filter: 'OF-CMP-02-A', sourceReference })

  const storedResult = await pool.query<{ payload: unknown }>(
    'SELECT payload FROM simulation_result WHERE simulation_id = $1 ORDER BY created_at DESC LIMIT 1',
    [variantA.simulationId],
  )
  const parsedResult = lireResultatScenario(storedResult.rows[0]!.payload)
  expect(parsedResult).not.toBeNull()
  const parallelSegment = parsedResult!.segments.find(segment => segment.slotId === world.slotIds[1])
  if (!parallelSegment) throw new Error('Le solveur réel doit utiliser le second slot pour supprimer le retard')
  const movedOperation = operations.find(operation => operation.id === parallelSegment.operationId)!
  const movedOrderId = movedOperation.orderId
  const remainingOrderId = movedOrderId === orderA.orderId ? orderB.orderId : orderA.orderId

  await page.getByTestId(`follow-${variantA.simulationId}`).click()
  await expect(page.getByTestId(`apply-order-${remainingOrderId}`)).toBeChecked()
  await page.getByTestId(`apply-order-${remainingOrderId}`).uncheck()
  await expect(page.getByTestId(`apply-order-${movedOrderId}`)).toBeChecked()
  const previewResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/simulations/${variantA.simulationId}/preview`))
  await page.getByTestId('apply-preview').click()
  const firstPreview = await previewResponse
  if (firstPreview.status() !== 200) throw new Error(`Prévisualisation refusée (${firstPreview.status()}): ${await firstPreview.text()}`)
  await expect(page.getByTestId('apply-preview-result')).toBeVisible()
  const publishedProfileId = await page.getByTestId('scenario-profile').inputValue()
  await page.getByTestId(`apply-order-${remainingOrderId}`).check()
  await expect(page.getByTestId('apply-preview-result')).toHaveCount(0)
  await page.getByTestId(`apply-order-${remainingOrderId}`).uncheck()
  await page.getByTestId('scenario-profile').selectOption(fixture.profileId)
  await page.getByTestId('scenario-profile').selectOption(publishedProfileId)
  await expect(page.getByTestId('apply-preview-result')).toHaveCount(0)
  const finalPreviewResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/simulations/${variantA.simulationId}/preview`))
  await page.getByTestId('apply-preview').click()
  expect((await finalPreviewResponse).status()).toBe(200)
  await expect(page.getByTestId('apply-preview-result')).toBeVisible()
  await page.getByTestId('apply-reason').fill('Application CMP-02 d’un OF entier avec reliquat explicite')
  await page.getByTestId('apply-confirm-check').check()
  const applyResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/simulations/${variantA.simulationId}/apply`))
  await page.getByTestId('apply-confirm').click()
  expect((await applyResponse).status()).toBe(200)
  await expect(page.getByTestId('gantt-root')).toHaveAttribute('data-loaded-version', '2')
  await expect(page.locator(`tr[data-scenario-id="${variantB.simulationId}"]`)).toHaveAttribute('data-cycle', 'STALE')
  await expect(page.getByTestId('apply-remainder')).toContainText('1 OF')
  expect(await activePlan(2)).toEqual({ segment_count: 2, slot_count: 2 })
  await page.screenshot({ path: `${CAPTURES}/03-application.png`, fullPage: true })
  record('application', { planVersion: 2, appliedOrderId: movedOrderId, remainingOrderId, otherVariant: 'STALE', selectionAndProfileInvalidation: true, active: await activePlan(2) })

  await page.getByTestId('apply-remainder').click()
  await expect(page.getByTestId(`scenario-order-${remainingOrderId}`)).toBeChecked()
  await expect(page.getByTestId(`scenario-order-${movedOrderId}`)).not.toBeChecked()
  await expect(page.getByTestId('scenario-parameters')).toContainText(variantA.simulationId)
  await page.getByTestId('hypothesis-kind').selectOption('none')
  const remainder = await createScenario(page, 'Reliquat CMP-02 abandonné')
  page.once('dialog', dialog => dialog.accept())
  const discardResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/simulations/${remainder.simulationId}/discard`))
  await page.getByTestId('scenario-discard').click()
  expect((await discardResponse).status()).toBe(200)
  await expect(page.locator(`tr[data-scenario-id="${remainder.simulationId}"]`)).toHaveAttribute('data-cycle', 'DISCARDED')
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-job-state', 'CANCELLED')
  await expect(page.getByTestId('gantt-root')).toHaveAttribute('data-loaded-version', '2')
  record('remainderAndDiscard', { simulationId: remainder.simulationId, parentSimulationId: variantA.simulationId, planVersion: 2, cycle: 'DISCARDED' })

  const versions = await pool.query<{ id: string; version: number }>(
    `SELECT pv.id, pv.version FROM plan_version pv JOIN section s ON s.id = pv.section_id
     WHERE s.id = $1 ORDER BY pv.version`,
    [world.sectionId],
  )
  const version1 = versions.rows.find(version => version.version === 1)!
  const version2 = versions.rows.find(version => version.version === 2)!
  await page.getByTestId('restore-target').selectOption(version1.id)
  await page.getByTestId('restore-reason').fill('Restauration CMP-02 après prévisualisation')
  const restorePreviewResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/versions/${version1.id}/restore-preview`))
  await page.getByTestId('restore-preview').click()
  const firstRestorePreview = await restorePreviewResponse
  if (firstRestorePreview.status() !== 202) throw new Error(`Restauration refusée (${firstRestorePreview.status()}): ${await firstRestorePreview.text()}`)
  await expect(page.getByTestId('restore-preview-result')).toBeVisible()
  await page.getByTestId('restore-confirm-check').check()
  const restoreResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/versions/${version1.id}/restore`))
  await page.getByTestId('restore-apply').click()
  expect((await restoreResponse).status()).toBe(200)
  await expect(page.getByTestId('gantt-root')).toHaveAttribute('data-loaded-version', '3')
  await expect(page.locator('tr[data-version="3"]')).toBeVisible()
  record('restore', { createdVersion: 3, targetVersion: 1, intermediateVersionsPreserved: true })

  await ajouterExceptionCalendrierAdmin(pool, {
    acteurId: fixture.adminId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    reason: 'Maintenance CMP-02 sur le slot utilisé par la version 2',
    at: instant(0),
  }, {
    schemaVersion: 1,
    kind: 'calendar.exception',
    reason: 'Maintenance CMP-02 sur le slot utilisé par la version 2',
    calendarId: world.calendarIds[1]!,
    exception: {
      kind: 'maintenance',
      startAt: iso(parallelSegment.start),
      endAt: iso(parallelSegment.end),
      label: 'Maintenance CMP-02 slot 1',
    },
  })
  await openPlanning(page, world, scenarioQuery)
  await expect(page.getByTestId('gantt-root')).toHaveAttribute('data-loaded-version', '3')
  await page.getByTestId('restore-target').selectOption(version2.id)
  await page.getByTestId('restore-reason').fill('Tentative de restauration après maintenance')
  const refusedRestoreResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/versions/${version2.id}/restore-preview`))
  await page.getByTestId('restore-preview').click()
  const refusedRestore = await refusedRestoreResponse
  expect(refusedRestore.status()).toBeGreaterThanOrEqual(400)
  await expect(page.getByTestId('history-error')).toBeVisible()
  await expect(page.getByTestId('restore-preview-result')).toHaveCount(0)
  expect(await pool.query('SELECT COUNT(*)::int AS count FROM plan_version WHERE section_id = $1', [world.sectionId])).toMatchObject({ rows: [{ count: 3 }] })
  expect(await activePlan(3)).toEqual({ segment_count: 2, slot_count: 1 })
  await page.screenshot({ path: `${CAPTURES}/04-restauration-refus.png`, fullPage: true })
  record('restoreRefusedAfterMaintenance', { status: refusedRestore.status(), historyVersions: 3, currentVersion: 3, active: await activePlan(3) })

  await openPlanning(page, world)
  await page.getByTestId('variant-breakdown').click()
  await page.getByTestId('hypothesis-label').fill('Panne non réalisée CMP-02')
  await page.getByTestId('hypothesis-detail').fill('Capacité simulée absente du calendrier réel, engagement interdit')
  await page.getByTestId('hypothesis-resource').selectOption(world.resourceIds[0]!)
  await page.getByTestId('hypothesis-start').fill(iso(0))
  await page.getByTestId('hypothesis-end').fill(iso(H))
  const capacityVariant = await createScenario(page, 'Variante panne non réalisée CMP-02')
  const capacityIssue = await traiterProchainJob(pool, 'worker-cmp-02-browser-capacity', {
    pythonPath: process.env.MESPA_PYTHON,
    now: () => instant(0),
  })
  expect(capacityIssue).toEqual({ jobId: capacityVariant.jobId, issue: 'succeeded' })
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-job-state', 'SUCCEEDED')
  const capacityPreviewResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/simulations/${capacityVariant.simulationId}/preview`))
  await page.getByTestId('apply-preview').click()
  const capacityPreview = await capacityPreviewResponse
  const capacityProblem = await capacityPreview.text()
  expect(capacityPreview.status()).toBeGreaterThanOrEqual(400)
  expect(capacityProblem).toMatch(/hypothèse/i)
  await expect(page.getByTestId('scenario-error')).toBeVisible()
  await expect(page.getByTestId('gantt-root')).toHaveAttribute('data-loaded-version', '3')
  record('capacityHypothesisNotRealized', { simulationId: capacityVariant.simulationId, status: capacityPreview.status(), planVersion: 3 })

  const readerContext = await authenticatedContext(browser, fixture.readerId)
  const readerPage = await readerContext.newPage()
  readerPage.on('pageerror', error => errors.push(error.message))
  await openPlanning(readerPage, world, scenarioQuery)
  await expect(readerPage.getByTestId('scenario-comparison')).toHaveAttribute('data-comparable', 'true')
  await expect(readerPage.getByTestId('scenario-submit')).toBeDisabled()
  await expect(readerPage.getByTestId('apply-preview')).toBeDisabled()
  await expect(readerPage.getByTestId('restore-preview')).toBeDisabled()
  await expect(readerPage.getByTestId('profile-frozen')).toBeDisabled()
  await readerPage.getByTestId('history-from').selectOption('1')
  await readerPage.getByTestId('history-to').selectOption('2')
  const historyCompareResponse = readerPage.waitForResponse(response => response.url().includes(`/api/v1/sections/${world.sectionId}/compare`))
  await readerPage.getByTestId('history-compare').click()
  expect((await historyCompareResponse).status()).toBe(200)
  await expect(readerPage.getByTestId('history-comparison')).toBeVisible()
  await readerPage.screenshot({ path: `${CAPTURES}/05-lecteur.png`, fullPage: true })
  record('reader', { compareScenarios: true, compareVersions: true, simulate: false, apply: false, restore: false })

  expect(errors).toEqual([])
  await readerContext.close()
  await context.close()
})

async function createStatusFixture() {
  const world = await createFixtureWorld(pool, 7)
  const adminId = await enTransaction(pool, client => createUser(client, world.siteId, 'admin'))
  const definition = {
    ...initialSchedulingProfile('PROFIL-CMP-02-STATUS'),
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
  }
  await pool.query(
    `INSERT INTO scheduling_profile (
       section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
     ) VALUES ($1, $2, 1, $3, $4, $5, $6)`,
    [
      world.sectionId,
      definition.code,
      JSON.stringify(definition.priorities),
      JSON.stringify(definition.objective),
      definition.zones.frozenUntilSeconds,
      definition.zones.limitedUntilSeconds,
    ],
  )
  const workforcePoolId = await enTransaction(pool, async client => {
    const poolId = await creerPoolEffectif(client, world.sectionId, 'EQUIPE-CMP-02')
    await declarerEffectif(client, poolId, [
      { startAt: instant(0), endAt: instant(H), headcount: 8 },
      { startAt: instant(H), endAt: instant(2 * H), headcount: 5 },
      { startAt: instant(2 * H), endAt: instant(3 * H), headcount: 2 },
    ])
    return poolId
  })
  const orders = []
  for (let index = 0; index < 7; index += 1) {
    const routing = await createRouting(pool, world, [{
      code: `OP-STATUS-${index + 1}`,
      durationSeconds: H,
      slotIds: [world.slotIds[index]!],
      interruptible: false,
      workforce: [{ poolId: workforcePoolId, setup: 0, startup: 0, run: 2 }],
    }])
    orders.push(await createOrder(pool, world, routing, `OF-CMP-02-STATUS-${index + 1}`))
  }
  await pool.query(
    'UPDATE work_order SET created_at = $2, due_at = NULL WHERE id = ANY($1::uuid[])',
    [orders.map(order => order.orderId), instant(0)],
  )
  await engageFixture(pool, world, [], [])
  return { world, adminId, orders, workforcePoolId }
}

test('CMP-02 · statuts réels et actions autorisées sans assimiler UNKNOWN à un plan vide', async ({ browser }) => {
  test.setTimeout(300_000)
  browserVersion = browser.version()
  const fixture = await createStatusFixture()
  const { world, orders } = fixture
  const context = await authenticatedContext(browser, world.userA)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await openPlanning(page, world)
  await page.getByTestId('scenario-horizon').fill(String(3 * H))

  await page.getByTestId('scenario-budget').fill('60')
  const optimal = await createScenario(page, 'Statut OPTIMAL CMP-02')
  await page.getByTestId('scenario-budget').fill('5')
  await page.getByTestId('scenario-deterministic-budget').fill('0.001')
  const feasible = await createScenario(page, 'Statut FEASIBLE CMP-02')
  await page.getByTestId('scenario-deterministic-budget').fill('0.000001')
  const unknown = await createScenario(page, 'Statut UNKNOWN CMP-02')
  await page.getByTestId('scenario-deterministic-budget').fill('')
  await page.getByTestId('scenario-budget').fill('60')
  const refused = await createScenario(page, 'Statut contrôleur refusé CMP-02')

  const resolveurRefus: WorkerResolver = async (cas, options) => {
    const output = await resoudre(cas, options)
    if (!output.ok) return output
    const resultat = structuredClone(output.resultat)
    if (resultat.segments[0]) resultat.segments[0].start += 1
    return { ...output, resultat }
  }
  const issues = [
    await traiterProchainJob(pool, 'worker-cmp-02-status-optimal', { pythonPath: process.env.MESPA_PYTHON, now: () => instant(0) }),
    await traiterProchainJob(pool, 'worker-cmp-02-status-feasible', { pythonPath: process.env.MESPA_PYTHON, now: () => instant(0) }),
    await traiterProchainJob(pool, 'worker-cmp-02-status-unknown', { pythonPath: process.env.MESPA_PYTHON, now: () => instant(0) }),
    await traiterProchainJob(pool, 'worker-cmp-02-status-refused', { pythonPath: process.env.MESPA_PYTHON, now: () => instant(0), resolveur: resolveurRefus }),
  ]
  expect(issues.map(issue => issue.issue)).toEqual(['succeeded', 'succeeded', 'failed', 'failed'])
  expect(issues.map(issue => issue.jobId)).toEqual([optimal.jobId, feasible.jobId, unknown.jobId, refused.jobId])

  const statusRows = await pool.query<{
    simulation_id: string
    state: string
    solver_status: string | null
    decision: string | null
  }>(
    `SELECT s.id AS simulation_id, j.state, sr.solver_status, sr.payload->'verification'->>'decision' AS decision
     FROM simulation s JOIN job j ON j.simulation_id = s.id
     LEFT JOIN simulation_result sr ON sr.simulation_id = s.id
     WHERE s.id = ANY($1::uuid[])`,
    [[optimal.simulationId, feasible.simulationId, unknown.simulationId, refused.simulationId]],
  )
  const statuses = new Map(statusRows.rows.map(row => [row.simulation_id, row]))
  expect(statuses.get(optimal.simulationId)).toMatchObject({ state: 'SUCCEEDED', solver_status: 'OPTIMAL', decision: 'ACCEPTED' })
  expect(statuses.get(feasible.simulationId)).toMatchObject({ state: 'SUCCEEDED', solver_status: 'FEASIBLE', decision: 'ACCEPTED' })
  expect(statuses.get(unknown.simulationId)).toMatchObject({ state: 'FAILED', solver_status: 'UNKNOWN', decision: 'REJECTED' })
  expect(statuses.get(refused.simulationId)).toMatchObject({ state: 'FAILED', solver_status: 'OPTIMAL', decision: 'REJECTED' })
  record('realSolverStatuses', {
    optimal: statuses.get(optimal.simulationId),
    feasible: statuses.get(feasible.simulationId),
    unknown: statuses.get(unknown.simulationId),
    controllerRefused: statuses.get(refused.simulationId),
  })

  await openPlanning(page, world, `&simulation=${feasible.simulationId}&compare=${optimal.simulationId},${feasible.simulationId}`)
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-solver-status', 'FEASIBLE')
  await expect(page.getByTestId('scenario-comparison')).toHaveAttribute('data-comparable', 'true')
  await expect(page.getByTestId('scenario-follow')).toContainText('la limite de temps')
  await expect(page.getByTestId(`apply-order-${orders[0]!.orderId}`)).toBeChecked()
  const feasiblePreviewResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/simulations/${feasible.simulationId}/preview`))
  await page.getByTestId('apply-preview').click()
  const feasiblePreview = await feasiblePreviewResponse
  if (feasiblePreview.status() !== 200) throw new Error(`FEASIBLE prévisualisation refusée (${feasiblePreview.status()}): ${await feasiblePreview.text()}`)
  await page.getByTestId('apply-reason').fill('Vérification FEASIBLE sans engagement dans ce test')
  await page.getByTestId('apply-confirm-check').check()
  await expect(page.getByTestId('apply-confirm')).toBeEnabled()
  record('feasibleActions', { compareOptimal: true, previewStatus: feasiblePreview.status(), confirmationEnabled: true, applied: false })
  await page.screenshot({ path: `${CAPTURES}/06-feasible.png`, fullPage: true })

  await openPlanning(page, world, `&simulation=${unknown.simulationId}&compare=${optimal.simulationId},${unknown.simulationId}`)
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-job-state', 'FAILED')
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-solver-status', 'UNKNOWN')
  await expect(page.getByTestId('scenario-comparison')).toHaveAttribute('data-comparable', 'false')
  await expect(page.getByTestId('comparison-diagnostic')).toContainText('Aucun plan vide')
  await expect(page.getByTestId('scenario-indicators')).toContainText('non calculable')
  const unknownPreviewResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/simulations/${unknown.simulationId}/preview`))
  await page.getByTestId('apply-preview').click()
  const unknownPreview = await unknownPreviewResponse
  expect(unknownPreview.status()).toBeGreaterThanOrEqual(400)
  record('unknownActions', { diagnostic: true, ranking: false, previewStatus: unknownPreview.status() })
  await page.screenshot({ path: `${CAPTURES}/07-unknown.png`, fullPage: true })

  await openPlanning(page, world, `&simulation=${refused.simulationId}&compare=${optimal.simulationId},${refused.simulationId}`)
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-job-state', 'FAILED')
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-solver-status', 'OPTIMAL')
  await expect(page.getByTestId('scenario-comparison')).toHaveAttribute('data-comparable', 'false')
  await expect(page.getByTestId('comparison-diagnostic')).toContainText('VERIFICATION_INDEPENDANTE_NON_ACCEPTEE')
  const refusedPreviewResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/simulations/${refused.simulationId}/preview`))
  await page.getByTestId('apply-preview').click()
  const refusedPreview = await refusedPreviewResponse
  expect(refusedPreview.status()).toBeGreaterThanOrEqual(400)
  record('controllerRefusedActions', { diagnostic: true, ranking: false, previewStatus: refusedPreview.status() })

  const profileId = await pool.query<{ id: string }>(
    'SELECT id FROM scheduling_profile WHERE section_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
    [world.sectionId],
  )
  const contexteVerrou = await enTransaction(pool, async client => {
    const photo = await construirePhotographieDansTransaction(client, {
      sectionId: world.sectionId,
      acteurId: world.userA,
      correlationId: crypto.randomUUID(),
      referenceDate: instant(0),
      horizonSeconds: 3 * H,
      profileId: profileId.rows[0]!.id,
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 5 },
      hypotheses: [],
      hypothesesCanonical: [],
    })
    return contexteDomainDepuisPhotographie(photo.input, instant(0)).contexte
  })
  await affecterOperationInitiale(pool, {
    sectionId: world.sectionId,
    operationId: orders[0]!.operationIds[0]!,
    slotId: world.slotIds[0]!,
    nouveauDebut: instant(0),
    versionAttendue: 1,
    verrou: { motif: 'Verrou réel incompatible avec la capacité fermée CMP-02' },
    acteurId: world.userA,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Affectation verrouillée pour le cas INFEASIBLE CMP-02',
    contexte: contexteVerrou,
  })
  const closedCalendar = await creerCalendrierAdmin(pool, {
    acteurId: fixture.adminId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    reason: 'Calendrier fermé pour le cas INFEASIBLE CMP-02',
    at: instant(0),
  }, {
    schemaVersion: 1,
    kind: 'calendar.create',
    reason: 'Calendrier fermé pour le cas INFEASIBLE CMP-02',
    siteId: world.siteId,
    label: 'Calendrier personnel fermé CMP-02',
    cycles: [{ label: 'Continu', shifts: [{ daysOfWeek: [1, 2, 3, 4, 5, 6, 7], startLocal: '00:00', endLocal: '00:00' }] }],
    exceptions: [{ kind: 'closure', startAt: iso(0), endAt: iso(3 * H), label: 'Capacité humaine indisponible CMP-02' }],
  })
  await affecterCalendrierAdmin(pool, {
    acteurId: fixture.adminId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    reason: 'Fermeture réelle de la capacité du groupe CMP-02',
    at: instant(0),
  }, {
    schemaVersion: 1,
    kind: 'calendar.assign',
    reason: 'Fermeture réelle de la capacité du groupe CMP-02',
    calendarId: closedCalendar.calendarId,
    cycleId: closedCalendar.cycleIds[0]!,
    poolId: fixture.workforcePoolId,
    fromAt: iso(0),
    toAt: iso(3 * H),
  })
  await openPlanning(page, world)
  await page.getByTestId('scenario-horizon').fill(String(3 * H))
  const infeasible = await createScenario(page, 'Statut INFEASIBLE CMP-02')
  const infeasibleIssue = await traiterProchainJob(pool, 'worker-cmp-02-status-infeasible', {
    pythonPath: process.env.MESPA_PYTHON,
    now: () => instant(0),
  })
  expect(infeasibleIssue).toMatchObject({ jobId: infeasible.jobId, issue: 'failed' })
  const infeasibleRow = await pool.query<{ state: string; solver_status: string | null; decision: string | null }>(
    `SELECT j.state, sr.solver_status, sr.payload->'verification'->>'decision' AS decision
     FROM simulation s JOIN job j ON j.simulation_id = s.id
     LEFT JOIN simulation_result sr ON sr.simulation_id = s.id WHERE s.id = $1`,
    [infeasible.simulationId],
  )
  expect(infeasibleRow.rows[0]).toMatchObject({ state: 'FAILED', solver_status: 'INFEASIBLE', decision: 'REJECTED' })

  await openPlanning(page, world, `&simulation=${infeasible.simulationId}&compare=${optimal.simulationId},${infeasible.simulationId}`)
  await expect(page.getByTestId('scenario-follow')).toHaveAttribute('data-solver-status', 'INFEASIBLE')
  await expect(page.getByTestId('scenario-comparison')).toHaveAttribute('data-comparable', 'false')
  await expect(page.getByTestId('comparison-diagnostic')).toContainText('STATUT_SOLVEUR_SANS_PLAN_COMPARABLE')
  await expect(page.getByTestId('scenario-comparison')).toContainText('CONTRAINTES_METIER_DIFFERENTES')
  const infeasiblePreviewResponse = page.waitForResponse(response => response.url().endsWith(`/api/v1/simulations/${infeasible.simulationId}/preview`))
  await page.getByTestId('apply-preview').click()
  const infeasiblePreview = await infeasiblePreviewResponse
  expect(infeasiblePreview.status()).toBeGreaterThanOrEqual(400)
  record('infeasibleActions', { ...infeasibleRow.rows[0], diagnostic: true, ranking: false, previewStatus: infeasiblePreview.status() })
  await page.screenshot({ path: `${CAPTURES}/08-infeasible.png`, fullPage: true })

  expect(errors).toEqual([])
  await context.close()
})
