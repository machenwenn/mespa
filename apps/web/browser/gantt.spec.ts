import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, platform } from 'node:os'
import { fileURLToPath } from 'node:url'

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { MoveResult } from '@mespa/contracts'
import { creerSessionAuth, ajouterExceptionCalendrier, enTransaction } from '@mespa/persistence'
import pg from 'pg'

import {
  H,
  ORIGINE_MS,
  createFixtureWorld,
  createOrder,
  createRouting,
  createVueFixture,
  engageFixture,
  iso,
  instant,
  operationFixture,
  type FixtureWorld,
} from './gantt-fixtures'

const APP_ROOT = fileURLToPath(new URL('../', import.meta.url))
const NEXT_BIN = fileURLToPath(new URL('../node_modules/next/dist/bin/next', import.meta.url))
const CAPTURES = fileURLToPath(new URL('../../../docs/recette/MES-027-captures/', import.meta.url))
const MEASURES = fileURLToPath(new URL('../../../docs/recette/MES-027-mesures.json', import.meta.url))
const BASE_URL = 'http://localhost:53026'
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
  mission: 'MES-027',
  case: 'GNT-02',
  origin: new Date(ORIGINE_MS).toISOString(),
  timezone: 'Europe/Paris',
  commit: process.env.MESPA_TEST_COMMIT ?? 'working-tree',
}

async function startServer(): Promise<void> {
  serverLogs = ''
  server = spawn(process.execPath, [NEXT_BIN, 'start', '--port', '53026', '--hostname', '127.0.0.1'], {
    cwd: APP_ROOT,
    env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', MESPA_SESSION_SECRET: SESSION_SECRET },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout?.on('data', chunk => { serverLogs += String(chunk).slice(-4000) })
  server.stderr?.on('data', chunk => { serverLogs += String(chunk).slice(-4000) })
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null || server.signalCode !== null) throw new Error(`Serveur Next arrêtée: ${serverLogs}`)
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
    throw new Error('La recette GNT-02 exige une base loopback se terminant par _browser')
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
  }
  writeFileSync(MEASURES, `${JSON.stringify(measures, null, 2)}\n`)
  await stopServer()
  await pool?.end()
})

async function authenticatedContext(browser: Browser, userId: string): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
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

async function openPlanning(page: Page, world: FixtureWorld, from = 72 * H, to = 120 * H): Promise<void> {
  const csrf = page.waitForResponse(response => response.url().includes('/api/v1/auth/csrf'))
  await page.goto(`${BASE_URL}/planning/${world.sectionId}?from=${encodeURIComponent(iso(from))}&to=${encodeURIComponent(iso(to))}`)
  await csrf
  await expect(page.getByTestId('gantt-root')).toHaveAttribute('data-csrf-ready', 'true')
  await expect(page.getByTestId('gantt-root')).not.toHaveAttribute('data-loaded-version', 'none', { timeout: 120_000 })
}

async function expectVersion(page: Page, version: number): Promise<void> {
  await expect(page.getByTestId('gantt-root')).toHaveAttribute('data-loaded-version', String(version))
}

async function createFunctionalFixture() {
  const world = await createFixtureWorld(pool, 5, { withoutCalendar: [4] })
  const definitions = [
    { code: 'OP-KEY', durationSeconds: 3 * H, slotIds: [world.slotIds[0]!] },
    { code: 'OP-MOUSE', durationSeconds: 3 * H, slotIds: [world.slotIds[1]!] },
    { code: 'OP-CLOSURE', durationSeconds: 3 * H, slotIds: [world.slotIds[2]!] },
    { code: 'OP-LOCK', durationSeconds: H, slotIds: [world.slotIds[3]!] },
    { code: 'OP-UNPLACED', durationSeconds: H, slotIds: [world.slotIds[0]!] },
    { code: 'OP-NOCAL', durationSeconds: H, slotIds: [world.slotIds[4]!] },
  ]
  const routing = await createRouting(pool, world, definitions)
  const order = await createOrder(pool, world, routing, 'OF-GNT-02-FONCTIONNEL')
  const operations = definitions.map((definition, index) => operationFixture(
    order.operationIds[index]!,
    order.orderId,
    definition.code,
    definition.durationSeconds,
    definition.slotIds,
  ))
  const byCode = new Map(operations.map(operation => [operation.code, operation]))
  const segment = (code: string, slotIndex: number, start: number, end: number) => ({
    operationId: byCode.get(code)!.id,
    slotId: world.slotIds[slotIndex]!,
    start,
    end,
  })
  await engageFixture(pool, world, operations, [
    segment('OP-KEY', 0, 80 * H, 82 * H),
    segment('OP-KEY', 0, 83 * H, 84 * H),
    segment('OP-MOUSE', 1, 80 * H, 82 * H),
    segment('OP-MOUSE', 1, 83 * H, 84 * H),
    segment('OP-CLOSURE', 2, 80 * H, 82 * H),
    segment('OP-CLOSURE', 2, 83 * H, 84 * H),
    segment('OP-LOCK', 3, 92 * H, 93 * H),
  ])
  return { world, operations, byCode }
}

async function segmentStarts(page: Page, operationId: string): Promise<string[]> {
  return page.locator(`[data-operation-id="${operationId}"]`).evaluateAll(elements => elements.map(element => {
    const key = element.getAttribute('data-segment-key') ?? ''
    return key.split(':').slice(2).join(':')
  }).sort())
}

async function segmentBounds(page: Page, operationId: string) {
  return page.locator(`[data-operation-id="${operationId}"]`).evaluateAll(elements => elements.map(element => {
    const key = element.getAttribute('data-segment-key') ?? ''
    return {
      startAt: key.split(':').slice(2).join(':'),
      endAt: element.getAttribute('data-end-at') ?? '',
    }
  }).sort((left, right) => left.startAt.localeCompare(right.startAt)))
}

const LOCAL_TIME = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

async function segmentLocalBounds(page: Page, operationId: string): Promise<string[]> {
  const bounds = await segmentBounds(page, operationId)
  return bounds.map(bound => `${LOCAL_TIME.format(new Date(bound.startAt))}–${LOCAL_TIME.format(new Date(bound.endAt))}`)
}

test('GNT-02 · deux sessions, clavier, souris, conflits, reconnexion et affectation', async ({ browser }) => {
  test.setTimeout(300_000)
  browserVersion = browser.version()
  const { world, byCode } = await createFunctionalFixture()
  const contextA = await authenticatedContext(browser, world.userA)
  const contextB = await authenticatedContext(browser, world.userB)
  const pageA = await contextA.newPage()
  const pageB = await contextB.newPage()
  const errors: string[] = []
  for (const page of [pageA, pageB]) page.on('pageerror', error => errors.push(error.message))
  let moveRequests = 0
  pageA.on('request', request => {
    if (request.url().includes('/move') && request.method() === 'POST') moveRequests += 1
  })
  try {
    await Promise.all([openPlanning(pageA, world), openPlanning(pageB, world)])
    await Promise.all([expectVersion(pageA, 1), expectVersion(pageB, 1)])
    await expect(pageA.locator('.gantt-segment')).toHaveCount(7)
    await pageA.screenshot({ path: `${CAPTURES}01-avant.png`, fullPage: false })

    const keyOperation = byCode.get('OP-KEY')!
    const initialLocalBounds = await segmentLocalBounds(pageA, keyOperation.id)
    expect(initialLocalBounds).toEqual(['08:00–10:00', '11:00–12:00'])
    const keySegment = pageA.locator(`[data-operation-id="${keyOperation.id}"]`).first()
    await keySegment.press('ArrowRight')
    await expect(pageA.getByTestId('drag-proposal')).toContainText('3600')
    await pageA.getByTestId('move-reason').fill('Translation clavier GNT-02')
    const keyResponse = pageA.waitForResponse(response => response.url().includes(`/${keyOperation.id}/move`) && response.request().method() === 'POST')
    const convergenceStart = Date.now()
    await keySegment.press('Enter')
    const keyHttpResponse = await keyResponse
    expect(keyHttpResponse.status()).toBe(200)
    const keyResult = MoveResult.parse(await keyHttpResponse.json())
    expect(keyResult.planVersion).toBe(2)
    await expectVersion(pageA, 2)
    await expectVersion(pageB, 2)
    const convergenceMs = Date.now() - convergenceStart
    expect(await segmentStarts(pageA, keyOperation.id)).toEqual([iso(81 * H), iso(84 * H)])
    expect(await segmentStarts(pageB, keyOperation.id)).toEqual([iso(81 * H), iso(84 * H)])
    const keyboardLocalBounds = await segmentLocalBounds(pageA, keyOperation.id)
    expect(keyboardLocalBounds).toEqual(['09:00–11:00', '12:00–13:00'])
    expect(await segmentLocalBounds(pageB, keyOperation.id)).toEqual(keyboardLocalBounds)
    await pageA.screenshot({ path: `${CAPTURES}02-apres-clavier.png`, fullPage: false })

    const mouseOperation = byCode.get('OP-MOUSE')!
    await pageA.getByTestId('move-reason').fill('Translation souris GNT-02')
    const mouseSegment = pageA.locator(`[data-operation-id="${mouseOperation.id}"]`).first()
    const box = await mouseSegment.boundingBox()
    if (!box) throw new Error('Segment souris invisible')
    await pageA.mouse.move(box.x + 8, box.y + box.height / 2)
    await pageA.mouse.down()
    await expect(pageA.getByTestId('drag-proposal')).toContainText('0 s')
    await pageA.mouse.move(box.x + 8 + 36, box.y + box.height / 2, { steps: 6 })
    await expect(pageA.getByTestId('drag-proposal')).toContainText('3600')
    const mouseResponse = pageA.waitForResponse(response => response.url().includes(`/${mouseOperation.id}/move`) && response.request().method() === 'POST')
    await pageA.mouse.up()
    const mouseHttpResponse = await mouseResponse
    expect(mouseHttpResponse.status()).toBe(200)
    const mouseResult = MoveResult.parse(await mouseHttpResponse.json())
    expect(mouseResult.planVersion).toBe(3)
    await Promise.all([expectVersion(pageA, 3), expectVersion(pageB, 3)])
    expect(await segmentStarts(pageA, mouseOperation.id)).toEqual(await segmentStarts(pageA, keyOperation.id))
    const mouseLocalBounds = await segmentLocalBounds(pageA, mouseOperation.id)
    expect(mouseLocalBounds).toEqual(keyboardLocalBounds)

    const closureOperation = byCode.get('OP-CLOSURE')!
    const calendarId = world.calendarIds[2]!
    await enTransaction(pool, client => ajouterExceptionCalendrier(client, calendarId, {
      kind: 'closure',
      startAt: instant(84 * H),
      endAt: instant(85 * H),
      label: 'Fermeture 12–13 GNT-02',
    }))
    const closureReload = pageA.waitForResponse(response => response.url().includes(`/api/v1/sections/${world.sectionId}/plan`) && response.request().method() === 'GET')
    await pageA.getByRole('button', { name: 'Relire', exact: true }).click()
    expect((await closureReload).status()).toBe(200)
    await expect(pageA.getByRole('button', { name: 'Relire', exact: true })).toBeEnabled()
    await pageA.getByTestId('move-reason').fill('Translation sur fermeture GNT-02')
    const closureSegment = pageA.locator(`[data-operation-id="${closureOperation.id}"]`).first()
    await closureSegment.press('ArrowRight')
    await expect(pageA.getByTestId('drag-proposal')).toContainText('3600')
    const closureResponse = pageA.waitForResponse(response => response.url().includes(`/${closureOperation.id}/move`) && response.request().method() === 'POST')
    await closureSegment.press('Enter')
    const closureStatus = (await closureResponse).status()
    expect(closureStatus).toBe(409)
    await expect(pageA.getByTestId('conflict')).toBeVisible()
    await Promise.all([expectVersion(pageA, 3), expectVersion(pageB, 3)])
    expect(await segmentStarts(pageA, closureOperation.id)).toEqual([iso(80 * H), iso(83 * H)])
    expect(await segmentLocalBounds(pageA, closureOperation.id)).toEqual(initialLocalBounds)
    await pageA.getByTestId('conflict').scrollIntoViewIfNeeded()
    await pageA.screenshot({ path: `${CAPTURES}03-conflit-fermeture.png`, fullPage: false })

    const lockOperation = byCode.get('OP-LOCK')!
    const lockSegmentA = pageA.locator(`[data-operation-id="${lockOperation.id}"]`).first()
    await lockSegmentA.press('ArrowRight')
    await expect(pageA.getByTestId('drag-proposal')).toContainText('3600')
    const lockSegmentB = pageB.locator(`[data-operation-id="${lockOperation.id}"]`).first()
    await lockSegmentB.click()
    await pageB.getByTestId('move-reason').fill('Verrou posé par la session B')
    const lockResponse = pageB.waitForResponse(response => response.url().includes(`/${lockOperation.id}/locks`) && response.request().method() === 'POST')
    await pageB.getByTestId('lock-submit').click()
    expect((await lockResponse).status()).toBe(201)
    await expect(pageA.getByTestId('drag-proposal')).toBeVisible()
    await expectVersion(pageA, 3)
    const lockedMoveResponse = pageA.waitForResponse(response => response.url().includes(`/${lockOperation.id}/move`) && response.request().method() === 'POST')
    await lockSegmentA.press('Enter')
    const concurrentLockStatus = (await lockedMoveResponse).status()
    expect(concurrentLockStatus).toBe(409)
    await expect(pageA.getByTestId('conflict')).toContainText('LOCK_CONFLICT')
    await expect(pageA.getByText(/Verrou par Session B/).first()).toBeVisible()
    await Promise.all([expectVersion(pageA, 3), expectVersion(pageB, 3)])
    await pageA.getByTestId('conflict').scrollIntoViewIfNeeded()
    await pageA.screenshot({ path: `${CAPTURES}04-verrou-concurrent.png`, fullPage: false })

    await pageB.getByTestId('move-reason').fill('Levée motivée après conflit GNT-02')
    const unlockResponse = pageB.waitForResponse(response => response.url().includes('/api/v1/locks/') && response.request().method() === 'DELETE')
    await pageB.getByTestId('unlock-submit').click()
    expect((await unlockResponse).status()).toBe(200)
    await pageA.locator(`[data-operation-id="${lockOperation.id}"]`).first().click()
    await contextA.setOffline(true)
    await expect(pageA.getByTestId('sync-state')).toContainText(/Connexion perdue|Repli|Hors ligne/)
    await contextA.setOffline(false)
    await expect(pageA.getByTestId('sync-state')).toHaveText('Synchronisé par SSE')
    await pageA.getByTestId('move-reason').fill('Translation après reconnexion GNT-02')
    await pageA.getByTestId('move-date').fill(iso(93 * H))
    const reconnectedResponse = pageA.waitForResponse(response => response.url().includes(`/${lockOperation.id}/move`) && response.request().method() === 'POST')
    await pageA.getByTestId('move-submit').click()
    const reconnectedHttpResponse = await reconnectedResponse
    expect(reconnectedHttpResponse.status()).toBe(200)
    const reconnectedResult = MoveResult.parse(await reconnectedHttpResponse.json())
    expect(reconnectedResult.planVersion).toBe(4)
    await Promise.all([expectVersion(pageA, 4), expectVersion(pageB, 4)])

    const beforeAbandon = moveRequests
    const abandonedSegment = pageA.locator(`[data-operation-id="${mouseOperation.id}"]`).first()
    await abandonedSegment.press('ArrowRight')
    await expect(pageA.getByTestId('drag-proposal')).toBeVisible()
    await abandonedSegment.press('Escape')
    await pageA.waitForTimeout(200)
    expect(moveRequests).toBe(beforeAbandon)
    await expectVersion(pageA, 4)

    const unplaced = byCode.get('OP-UNPLACED')!
    await pageA.getByTestId('unplaced-list').getByRole('button', { name: /OP-UNPLACED/ }).click()
    await pageA.getByTestId('assign-slot').selectOption(world.slotIds[0]!)
    await pageA.getByTestId('assign-start').fill(iso(102 * H))
    await pageA.getByTestId('move-reason').fill('Affectation initiale navigateur GNT-02')
    const assignResponse = pageA.waitForResponse(response => response.url().includes(`/${unplaced.id}/assign`) && response.request().method() === 'POST')
    await pageA.getByTestId('assign-submit').click()
    const assignHttpResponse = await assignResponse
    expect(assignHttpResponse.status()).toBe(200)
    const assignResult = MoveResult.parse(await assignHttpResponse.json())
    expect(assignResult.planVersion).toBe(5)
    await Promise.all([expectVersion(pageA, 5), expectVersion(pageB, 5)])
    const assigned = await pool.query<{ start_at: Date; end_at: Date }>(
      'SELECT start_at, end_at FROM plan_segment_active WHERE operation_id = $1',
      [unplaced.id],
    )
    expect(assigned.rows[0]).toEqual({ start_at: instant(102 * H), end_at: instant(103 * H) })

    const noCalendar = byCode.get('OP-NOCAL')!
    await pageA.getByTestId('unplaced-list').getByRole('button', { name: /OP-NOCAL/ }).click()
    await pageA.getByTestId('assign-slot').selectOption(world.slotIds[4]!)
    await pageA.getByTestId('assign-start').fill(iso(102 * H))
    await pageA.getByTestId('move-reason').fill('Affectation sans plage ouverte GNT-02')
    const noCalendarResponse = pageA.waitForResponse(response => response.url().includes(`/${noCalendar.id}/assign`) && response.request().method() === 'POST')
    await pageA.getByTestId('assign-submit').click()
    const noCalendarStatus = (await noCalendarResponse).status()
    expect(noCalendarStatus).toBe(409)
    await expect(pageA.getByTestId('conflict')).toBeVisible()
    await expect(pageA.getByRole('button', { name: 'Relire et confirmer l’intention' })).toHaveCount(0)
    const noCalendarRetryResponse = pageA.waitForResponse(response => response.url().includes(`/${noCalendar.id}/assign`) && response.request().method() === 'POST')
    await pageA.getByTestId('assign-submit').click()
    const noCalendarRetryStatus = (await noCalendarRetryResponse).status()
    expect(noCalendarRetryStatus).toBe(409)
    expect((await pool.query('SELECT count(*)::int AS count FROM plan_segment_active WHERE operation_id = $1', [noCalendar.id])).rows[0]!.count).toBe(0)
    await expect(pageA.getByText('Capacité absente').first()).toBeVisible()

    await pageA.getByTestId('zoom').selectOption('hour')
    await pageA.locator('.gantt-scroll').evaluate(element => { element.scrollLeft = 1336 })
    await pageA.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await pageA.waitForTimeout(100)
    const partial = await pageA.locator(`[data-operation-id="${keyOperation.id}"]`).first().boundingBox()
    const viewport = await pageA.locator('.gantt-scroll').boundingBox()
    if (!partial || !viewport) throw new Error('Segment partiellement visible introuvable')
    expect(partial.x).toBeLessThan(viewport.x)
    expect(partial.x + partial.width).toBeGreaterThan(viewport.x)
    expect(partial.y).toBeGreaterThanOrEqual(viewport.y)
    expect(partial.y).toBeLessThan(viewport.y + viewport.height)
    const partialClipPx = Math.round(viewport.x - partial.x)
    const partialVisiblePx = Math.round(Math.min(partial.x + partial.width, viewport.x + viewport.width) - Math.max(partial.x, viewport.x))
    expect(partialClipPx).toBeGreaterThan(0)
    expect(partialVisiblePx).toBeGreaterThan(0)
    await expectVersion(pageA, 5)
    await pageA.screenshot({ path: `${CAPTURES}05-partiel.png`, fullPage: false })
    await pageA.getByText('Charge machine et effectifs agrégés', { exact: true }).scrollIntoViewIfNeeded()
    await pageA.screenshot({ path: `${CAPTURES}05b-capacite.png`, fullPage: false })

    measures.functional = {
      convergenceMs,
      initialLocalBounds,
      keyboardLocalBounds,
      mouseLocalBounds,
      keyboardStarts: await segmentStarts(pageA, keyOperation.id),
      mouseStarts: await segmentStarts(pageA, mouseOperation.id),
      closureStatus,
      concurrentLockStatus,
      reconnection: true,
      abandonedWithoutWrite: true,
      initialAssignment: { startAt: iso(102 * H), endAt: iso(103 * H) },
      noCalendarStatus,
      noCalendarRetryStatus,
      partiallyVisible: true,
      partialClipPx,
      partialVisiblePx,
      returnedVersions: [keyResult.planVersion, mouseResult.planVersion, reconnectedResult.planVersion, assignResult.planVersion],
      finalVersion: assignResult.planVersion,
      pageErrors: errors,
    }
    expect(errors).toEqual([])
  } finally {
    await contextA.close()
    await contextB.close()
  }
})

test('GNT-02 · mesure Chromium réelle sur 5 000 segments et 200 ressources', async ({ browser }) => {
  test.setTimeout(300_000)
  browserVersion = browser.version()
  const preparationStart = Date.now()
  const { world, operations, segments } = await createVueFixture(pool)
  const fixtureMs = Date.now() - preparationStart
  expect(operations).toHaveLength(5000)
  expect(segments).toHaveLength(5000)
  expect(world.slotIds).toHaveLength(200)
  const context = await authenticatedContext(browser, world.userA)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    const loadStart = Date.now()
    const lastSegmentEnd = Math.max(...segments.map(segment => segment.end))
    const windowEnd = lastSegmentEnd + 2 * H
    await openPlanning(page, world, 79 * H, windowEnd)
    await expectVersion(page, 1)
    await expect(page.getByTestId('plan-version')).toContainText('5000 segment(s)')
    const loadMs = Date.now() - loadStart
    const domSegments = await page.locator('.gantt-segment').count()
    const domRows = await page.locator('.gantt-row').count()
    expect(domSegments).toBeGreaterThan(0)
    expect(domSegments).toBeLessThan(5000)
    expect(domRows).toBeLessThan(200)

    const zoomStart = Date.now()
    await page.getByTestId('zoom').selectOption('hour')
    await expect(page.locator('.gantt-view')).toHaveAttribute('data-zoom', 'hour')
    const zoomMs = Date.now() - zoomStart
    await page.getByTestId('zoom').selectOption('day')
    await expect(page.locator('.gantt-view')).toHaveAttribute('data-zoom', 'day')

    await page.locator('.gantt-scroll').evaluate(element => { element.scrollTop = element.scrollHeight })
    const rendered = await page.locator('.gantt-segment').evaluateAll(elements => {
      const element = elements[Math.floor(elements.length / 2)] as HTMLButtonElement | undefined
      if (!element) return null
      const result = {
        operationId: element.dataset.operationId ?? '',
        segmentKey: element.dataset.segmentKey ?? '',
      }
      element.click()
      return result
    })
    if (!rendered?.operationId || !rendered.segmentKey) throw new Error('Segment rendu sans identité exploitable')
    const { operationId, segmentKey } = rendered
    const startAt = segmentKey.split(':').slice(2).join(':')
    const proposedStartAt = iso(lastSegmentEnd)
    await expect(page.getByTestId('move-date')).toBeVisible()
    await page.getByTestId('move-date').fill(proposedStartAt)
    await page.getByTestId('move-reason').fill('Translation mesurée VUE GNT-02')
    const moveStart = Date.now()
    const moveResponse = page.waitForResponse(response => response.url().includes(`/${operationId}/move`) && response.request().method() === 'POST', { timeout: 60_000 })
    await page.getByTestId('move-submit').click()
    const httpResponse = await moveResponse
    expect(httpResponse.status()).toBe(200)
    const moveResult = await httpResponse.json() as { planVersion: number }
    expect(moveResult.planVersion).toBe(2)
    const moveResponseMs = Date.now() - moveStart
    await expectVersion(page, moveResult.planVersion)
    await expect(page.getByTestId('plan-version')).toContainText('5000 segment(s)')
    const moveMs = Date.now() - moveStart
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.screenshot({ path: `${CAPTURES}06-vue-5000.png`, fullPage: false })
    expect(errors).toEqual([])
    measures.vue = {
      profile: 'VUE',
      segments: segments.length,
      resources: world.slotIds.length,
      viewport: page.viewportSize(),
      fixturePreparationMs: fixtureMs,
      loadMs,
      zoomMs,
      moveResponseMs,
      moveMs,
      translatedOperation: { operationId, startAt, proposedStartAt },
      domSegments,
      domRows,
      finalVersion: moveResult.planVersion,
      pageErrors: errors,
    }
  } finally {
    await context.close()
  }
})
