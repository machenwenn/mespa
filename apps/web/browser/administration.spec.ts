import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { expect, test } from '@playwright/test'
import { totpAt } from '@mespa/application'
import pg from 'pg'

const APP_ROOT = fileURLToPath(new URL('../', import.meta.url))
const NEXT_BIN = fileURLToPath(new URL('../node_modules/next/dist/bin/next', import.meta.url))
const CAPTURES = fileURLToPath(new URL('../../../docs/recette/MES-026-captures/', import.meta.url))
const BASE_URL = 'http://localhost:53026'
const PASSWORD = 'mot-de-passe-FICTIF-NAVIGATEUR-026'

let pool: pg.Pool
let server: ChildProcess | undefined
let serverLogs = ''

async function startServer(): Promise<void> {
  serverLogs = ''
  server = spawn(process.execPath, [NEXT_BIN, 'start', '--port', '53026', '--hostname', '127.0.0.1'], {
    cwd: APP_ROOT,
    env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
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
  const reset = process.env.MESPA_BROWSER_ALLOW_RESET
  if (!databaseUrl || reset !== '1') {
    throw new Error('Définir DATABASE_URL et MESPA_BROWSER_ALLOW_RESET=1 exclusivement pour une base jetable')
  }
  const url = new URL(databaseUrl)
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname) || !url.pathname.endsWith('_browser')) {
    throw new Error('La recette navigateur exige une base loopback dont le nom se termine par _browser')
  }
  pool = new pg.Pool({ connectionString: databaseUrl })
  if (reset === '1') {
    await pool.query('TRUNCATE site CASCADE')
    await pool.query('TRUNCATE mespa_user CASCADE')
  }
  mkdirSync(CAPTURES, { recursive: true })
  await startServer()
})

test.afterAll(async () => {
  await stopServer()
  await pool?.end()
})

test('ADM-02 · parcours navigateur complet, refus accessible et persistance après redémarrage', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('dialog', dialog => dialog.accept())

  const sectionCard = (title: string) => page.locator('section.card').filter({
    has: page.getByRole('heading', { name: title, exact: true }),
  }).last()
  const formCard = (title: string) => page.locator('form.card').filter({
    has: page.getByRole('heading', { name: title, exact: true }),
  }).last()
  const setFields = async (card: ReturnType<typeof sectionCard>, values: Record<string, string | string[]>) => {
    for (const [name, value] of Object.entries(values)) {
      const field = card.locator(`[name="${name}"]`)
      const tag = await field.evaluate(element => element.tagName)
      if (tag === 'SELECT') {
        await field.selectOption(Array.isArray(value) ? value.map(label => ({ label })) : { label: value })
      } else {
        await field.fill(Array.isArray(value) ? value.join('\n') : value)
      }
    }
  }
  const submit = async (title: string) => {
    const card = sectionCard(title)
    const waiting = page.waitForResponse(response => response.url().includes('/api/v1/administration/commands') && response.request().method() === 'POST')
    await card.getByRole('button', { name: 'Enregistrer', exact: true }).click()
    const response = await waiting
    if (response.status() !== 200) throw new Error(`Commande refusée (${response.status()}): ${await response.text()}`)
    const payload = await response.json() as { result: Record<string, unknown> }
    await page.waitForLoadState('networkidle')
    return payload.result
  }

  await page.goto(`${BASE_URL}/`)
  await expect(page).toHaveURL(/\/amorcage$/)
  await page.getByLabel('Adresse électronique').fill('admin-navigateur@example.invalid')
  await page.getByLabel('Nom affiché').fill('Administratrice navigateur fictive')
  await page.getByLabel('Code du site initial').fill('SITE-BROWSER')
  await page.getByLabel('Fuseau du site').fill('Europe/Paris')
  await page.getByLabel('Mot de passe', { exact: true }).fill(PASSWORD)
  const bootstrapWaiting = page.waitForResponse(response => response.url().includes('/api/v1/auth/bootstrap'))
  await page.getByRole('button', { name: 'Créer l’administrateur' }).click()
  expect((await bootstrapWaiting).status()).toBe(201)
  const secret = await page.getByLabel('Clé manuelle').inputValue()
  expect(secret.length).toBeGreaterThan(16)
  await page.getByLabel('Code MFA à six chiffres').focus()
  await page.keyboard.type(totpAt(secret, Date.now()))
  const mfaWaiting = page.waitForResponse(response => response.url().includes('/api/v1/auth/mfa'))
  await page.keyboard.press('Enter')
  expect((await mfaWaiting).status()).toBe(200)
  await expect(page).toHaveURL(/\/administration$/)
  await expect(page.getByText('Aucune ressource dans ce périmètre.', { exact: false })).toBeVisible()
  await page.getByText('Aucune ressource dans ce périmètre.', { exact: false }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${CAPTURES}01-vide.png`, fullPage: false })

  const section = sectionCard('Créer une section')
  await setFields(section, {
    siteId: 'SITE-BROWSER — Europe/Paris',
    code: 'code invalide',
    name: 'Atelier refusé',
    reason: 'Validation serveur et focus sur le premier champ',
  })
  await section.locator('form').evaluate(form => { (form as HTMLFormElement).noValidate = true })
  const refusedWaiting = page.waitForResponse(response => response.url().includes('/api/v1/administration/commands'))
  await section.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  expect((await refusedWaiting).status()).toBe(422)
  await expect(section.locator('[name="code"]')).toHaveValue('code invalide')
  await expect(section.locator('[name="code"]')).toBeFocused()
  await expect(section.getByText('Commande refusée.')).toBeVisible()
  await section.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${CAPTURES}03-refuse.png`, fullPage: false })
  await setFields(section, { code: 'SECTION-A', name: 'Atelier A', reason: 'Création navigateur de la section A' })
  await submit('Créer une section')
  await setFields(sectionCard('Créer une section'), {
    siteId: 'SITE-BROWSER — Europe/Paris',
    code: 'SECTION-B',
    name: 'Atelier B',
    reason: 'Création navigateur de la section B',
  })
  await submit('Créer une section')

  await setFields(sectionCard('Créer une machine et ses slots'), {
    sectionId: 'SECTION-A — Atelier A',
    code: 'M-A',
    resourceKind: 'Machine',
    slots: 'Slot A1\nSlot A2',
    reason: 'Machine navigateur à deux slots',
  })
  await submit('Créer une machine et ses slots')
  await expect(page.getByText('M-A', { exact: true }).first()).toBeVisible()
  await setFields(sectionCard('Créer un groupe d’alternatives'), {
    sectionId: 'SECTION-A — Atelier A',
    code: 'GROUPE-A',
    slotIds: ['M-A — Slot A1', 'M-A — Slot A2'],
    reason: 'Groupe navigateur de deux alternatives',
  })
  await submit('Créer un groupe d’alternatives')

  await setFields(sectionCard('Créer un calendrier'), {
    siteId: 'SITE-BROWSER — Europe/Paris',
    label: 'Calendrier nuit',
    cycles: 'Nuit|1,2,3,4,5,6,7|22:00|06:00',
    reason: 'Cycle navigateur 22 h–06 h',
  })
  await submit('Créer un calendrier')
  await setFields(sectionCard('Affecter un calendrier'), {
    calendarId: 'Calendrier nuit',
    cycleId: 'Calendrier nuit — Nuit',
    targetType: 'Ressource',
    target: 'M-A (v1)',
    fromAt: '2027-01-11T00:00:00+01:00',
    toAt: '2027-03-30T00:00:00+02:00',
    reason: 'Affectation navigateur hiver et DST',
  })
  await submit('Affecter un calendrier')
  await setFields(sectionCard('Ajouter une exception'), {
    calendarId: 'Calendrier nuit',
    kind: 'Fermeture',
    startAt: '2027-01-12T01:00:00Z',
    endAt: '2027-01-12T02:00:00Z',
    label: 'Fermeture synthétique',
    reason: 'Exception navigateur hivernale',
  })
  await submit('Ajouter une exception')
  await setFields(sectionCard('Créer un groupe d’effectif'), {
    sectionId: 'SECTION-A — Atelier A',
    code: 'EQUIPE-A',
    windows: '2027-01-11T21:00:00Z|2027-01-11T23:00:00Z|2\n2027-01-11T23:00:00Z|2027-01-12T01:00:00Z|2\n2027-01-12T01:00:00Z|2027-01-12T02:00:00Z|2\n2027-01-12T02:00:00Z|2027-01-12T05:00:00Z|0',
    reason: 'Effectifs navigateur ouvert, fermé, zéro et inconnu',
  })
  await submit('Créer un groupe d’effectif')

  const calendarForm = formCard('Aperçu journalier')
  const preview = async (date: string) => {
    await setFields(calendarForm, {
      sectionId: 'SECTION-A — Atelier A',
      resource: 'M-A (v1)',
      poolId: 'EQUIPE-A',
      date,
    })
    const waiting = page.waitForResponse(response => response.url().includes('/api/v1/administration/calendar-preview'))
    await calendarForm.getByRole('button', { name: 'Afficher l’apercu' }).click()
    const response = await waiting
    if (response.status() !== 200) throw new Error(`Aperçu refusé (${response.status()}): ${await response.text()}`)
    return await response.json() as { result: { slots: { intervals: { startAt: string; endAt: string; status: string }[] }[] } }
  }
  const winter = await preview('2027-01-12')
  const winterStatuses = new Set(winter.result.slots[0]!.intervals.map(interval => interval.status))
  expect(winterStatuses).toEqual(new Set(['OUVERT', 'FERME', 'ZERO', 'INCONNU']))
  const dst27 = await preview('2027-03-27')
  const dst28 = await preview('2027-03-28')
  const nightStart = Date.parse('2027-03-27T21:00:00Z')
  const nightEnd = Date.parse('2027-03-28T04:00:00Z')
  const openMilliseconds = [dst27, dst28].flatMap(result => result.result.slots[0]!.intervals).reduce((total, interval) => {
    if (interval.status === 'FERME') return total
    const start = Math.max(nightStart, Date.parse(interval.startAt))
    const end = Math.min(nightEnd, Date.parse(interval.endAt))
    return total + Math.max(0, end - start)
  }, 0)
  expect(openMilliseconds).toBe(7 * 3_600_000)

  const routing = sectionCard('Enregistrer un brouillon de gamme')
  await setFields(routing, {
    siteId: 'SITE-BROWSER — Europe/Paris',
    articleCode: 'ART-BROWSER',
    unit: 'piece',
    revisionCode: 'REV-A',
    revisionVersion: '1',
    routingCode: 'GAM-02',
    routingVersion: '1',
    validFrom: '2020-01-01T00:00:00Z',
    validTo: '2030-01-01T00:00:00Z',
    reason: 'Brouillon navigateur GAM-02 REV-A',
  })
  const codes = ['OP-10', 'OP-20', 'OP-30', 'OP-40']
  const durations = [7200, 18000, 3600, 10800]
  for (let index = 0; index < codes.length; index += 1) {
    if (index > 0) await page.getByRole('button', { name: 'Ajouter une opération' }).click()
    const operation = page.locator('.routing-editor > fieldset.card').nth(index)
    await operation.getByLabel('Code', { exact: true }).fill(codes[index]!)
    await operation.getByLabel('Quantité de référence').fill('1')
    await operation.getByLabel('Temps brut (s)').fill(String(durations[index]))
    await operation.getByLabel('Réglage (s)').fill('0')
    await operation.getByLabel('Démarrage (s)').fill('0')
    await operation.getByLabel('Efficience (ratio)').fill('1')
    await operation.getByLabel('Interruptible', { exact: true }).selectOption('false')
    await operation.getByLabel('Pauses', { exact: true }).selectOption('AUCUNE')
    await operation.getByLabel(/Prédécesseurs/).fill(index === 0 ? '' : `${codes[index - 1]}:0`)
    await operation.getByLabel('GROUPE-A', { exact: true }).check()
    await operation.getByLabel(`${codes[index]} EQUIPE-A réglage`, { exact: true }).fill('1')
    await operation.getByLabel(`${codes[index]} EQUIPE-A démarrage`, { exact: true }).fill('1')
    await operation.getByLabel(`${codes[index]} EQUIPE-A marche`, { exact: true }).fill('2')
  }
  await submit('Enregistrer un brouillon de gamme')
  await setFields(sectionCard('Publier un brouillon immuable'), {
    routing: 'ART-BROWSER REV-A — GAM-02 (v1)',
    reason: 'Publication navigateur immuable REV-A',
  })
  await submit('Publier un brouillon immuable')

  for (const number of ['OF-BROWSER-001', 'OF-BROWSER-002']) {
    await setFields(sectionCard('Créer un OF'), {
      sectionId: 'SECTION-A — Atelier A',
      articleRevisionId: 'ART-BROWSER REV-A v1 — piece',
      quantity: '1',
      unit: 'piece',
      dueAt: '2027-01-20T00:00:00Z',
      source: 'ERP-TEST',
      number,
      sequence: '1',
      urgencyMotive: number.endsWith('001') ? 'Urgence synthétique motivée' : '',
      urgencyWeight: number.endsWith('001') ? '2' : '',
      urgencyValidUntil: number.endsWith('001') ? '2027-01-21T00:00:00Z' : '',
      reason: `Création navigateur ${number}`,
    })
    await submit('Créer un OF')
  }

  const releaseForm = formCard('Prévisualiser la libération')
  for (const number of ['OF-BROWSER-001', 'OF-BROWSER-002']) {
    await setFields(releaseForm, { order: `${number} (v1)` })
    const waiting = page.waitForResponse(response => response.url().includes('/api/v1/administration/release-preview'))
    await releaseForm.getByRole('button', { name: 'Calculer la charge serveur' }).click()
    const response = await waiting
    if (response.status() !== 200) throw new Error(`Libération refusée (${response.status()}): ${await response.text()}`)
    const previewBody = await response.json() as { result: { totalSeconds: number } }
    expect(previewBody.result.totalSeconds).toBe(39_600)
    const confirmation = sectionCard('Confirmer la libération')
    await confirmation.locator('[name="confirmation"]').check()
    await confirmation.locator('[name="reason"]').fill(`Libération navigateur confirmée ${number}`)
    const released = await submit('Confirmer la libération')
    expect(released.totalSeconds).toBe(39_600)
  }

  await setFields(routing, {
    revisionCode: 'REV-B',
    revisionVersion: '2',
    routingVersion: '2',
    reason: 'Révision maître navigateur ultérieure REV-B',
  })
  await page.locator('.routing-editor > fieldset.card').first().getByLabel('Temps brut (s)').fill('9000')
  await submit('Enregistrer un brouillon de gamme')
  await setFields(sectionCard('Publier un brouillon immuable'), {
    routing: 'ART-BROWSER REV-B — GAM-02 (v1)',
    reason: 'Publication navigateur immuable REV-B',
  })
  await submit('Publier un brouillon immuable')

  const ordersTable = page.locator('table').filter({ has: page.locator('caption').filter({ hasText: 'OF —' }) })
  const firstRow = ordersTable.locator('tbody tr').filter({ hasText: 'OF-BROWSER-001' }).last()
  await expect(firstRow).toContainText('39600 s / 39600 s')
  await firstRow.getByRole('link', { name: 'Ouvrir' }).click()
  await expect(page).toHaveURL(/workOrder=/)
  await page.waitForLoadState('networkidle')
  const progress = sectionCard('Saisir ou corriger l’avancement')
  await setFields(progress, {
    operation: 'OP-10 (v1)',
    quantityConforme: '0.25',
    at: '2027-01-12T08:00:00Z',
    reason: 'Avancement navigateur calculé sur instantané REV-A',
  })
  const firstProgress = await submit('Saisir ou corriger l’avancement')
  expect(firstProgress).toMatchObject({ remainingSeconds: 5400, origin: 'quantite-restante' })
  await setFields(sectionCard('Saisir ou corriger l’avancement'), {
    operation: 'OP-10 (v2)',
    quantityConforme: '0.25',
    resteAFaire: '900',
    at: '2027-01-12T09:00:00Z',
    reason: 'Correction navigateur validée et auditée',
  })
  const correction = await submit('Saisir ou corriger l’avancement')
  expect(correction).toMatchObject({ remainingSeconds: 900, origin: 'reste-valide' })
  await expect(page.getByText(/reste-valide/).first()).toBeVisible()

  await stopServer()
  await startServer()
  await page.reload()
  await expect(page.getByText(/reste-valide/).first()).toBeVisible()
  await expect(page.getByText(/900 s/).first()).toBeVisible()
  await page.locator('section.card').filter({ hasText: 'Suivi par opération' }).last().scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${CAPTURES}02-valide.png`, fullPage: false })

  const orders = await pool.query<{
    number: string
    total: number
  }>(
    `SELECT e.number, COALESCE(sum(o.duration_seconds), 0)::int AS total
     FROM work_order w
     JOIN work_order_external_ref e ON e.work_order_id = w.id
     LEFT JOIN work_order_operation o ON o.work_order_id = w.id
     WHERE e.number LIKE 'OF-BROWSER-%'
     GROUP BY e.number ORDER BY e.number`,
  )
  expect(orders.rows).toEqual([
    { number: 'OF-BROWSER-001', total: 39_600 },
    { number: 'OF-BROWSER-002', total: 39_600 },
  ])
  const frozenSlots = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM routing_step_slot rss
     JOIN routing_step rs ON rs.id = rss.step_id
     JOIN routing g ON g.id = rs.routing_id
     JOIN article_revision ar ON ar.id = g.article_revision_id
     WHERE g.code = 'GAM-02' AND g.version = 1 AND ar.code = 'REV-A'`,
  )
  expect(frozenSlots.rows[0]!.count).toBe(8)
  const audit = await pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM audit_event WHERE action = 'work-order.progress' AND motive = 'Correction navigateur validée et auditée'",
  )
  expect(audit.rows[0]!.count).toBe(1)

  await setFields(sectionCard('Créer un utilisateur'), {
    email: 'admin-ressource-navigateur@example.invalid',
    displayName: 'Admin ressource navigateur fictif',
    password: 'mot-de-passe-FICTIF-RESSOURCE-026',
    roleCode: 'Administrateur',
    scope: 'Ressource — M-A',
    reason: 'Délégation navigateur à la seule ressource M-A',
  })
  await submit('Créer un utilisateur')
  const logoutWaiting = page.waitForResponse(response => response.url().includes('/api/v1/auth/logout'))
  await page.getByRole('button', { name: 'Se déconnecter' }).click()
  expect((await logoutWaiting).status()).toBe(200)
  await expect(page).toHaveURL(/\/connexion$/)
  await page.getByLabel('Adresse électronique').fill('admin-ressource-navigateur@example.invalid')
  await page.getByLabel('Mot de passe', { exact: true }).fill('mot-de-passe-FICTIF-RESSOURCE-026')
  const resourceLoginWaiting = page.waitForResponse(response => response.url().includes('/api/v1/auth/login'))
  await page.getByRole('button', { name: 'Se connecter' }).click()
  expect((await resourceLoginWaiting).status()).toBe(200)
  const resourceSecret = await page.getByLabel('Clé manuelle').inputValue()
  await page.getByLabel('Code MFA à six chiffres').focus()
  await page.keyboard.type(totpAt(resourceSecret, Date.now()))
  const resourceMfaWaiting = page.waitForResponse(response => response.url().includes('/api/v1/auth/mfa'))
  await page.keyboard.press('Enter')
  expect((await resourceMfaWaiting).status()).toBe(200)
  await expect(page).toHaveURL(/\/administration$/)
  await expect(page.getByRole('heading', { name: 'Ressource M-A', exact: true })).toBeVisible()
  await expect(page.getByText('Slots de cette ressource uniquement')).toBeVisible()
  expect(await page.getByText('SECTION-B', { exact: false }).count()).toBe(0)
  const secondPage = await page.context().newPage()
  secondPage.on('pageerror', error => errors.push(error.message))
  secondPage.on('dialog', dialog => dialog.accept())
  await secondPage.goto('/administration')
  await expect(secondPage.getByRole('heading', { name: 'Ressource M-A', exact: true })).toBeVisible()
  const firstForm = sectionCard('Modifier cette ressource')
  const secondForm = secondPage.locator('section.card').filter({
    has: secondPage.getByRole('heading', { name: 'Modifier cette ressource', exact: true }),
  }).last()
  await firstForm.locator('[name="code"]').fill('M-A-RESSOURCE')
  await firstForm.locator('[name="reason"]').fill('Première modification navigateur concurrente')
  await secondForm.locator('[name="code"]').fill('M-A-CONFLIT')
  await secondForm.locator('[name="reason"]').fill('Seconde modification navigateur concurrente')
  const firstWaiting = page.waitForResponse(response => response.url().includes('/api/v1/administration/commands') && response.request().method() === 'POST')
  const secondWaiting = secondPage.waitForResponse(response => response.url().includes('/api/v1/administration/commands') && response.request().method() === 'POST')
  await Promise.all([
    firstForm.getByRole('button', { name: 'Enregistrer', exact: true }).click(),
    secondForm.getByRole('button', { name: 'Enregistrer', exact: true }).click(),
  ])
  const [firstResponse, secondResponse] = await Promise.all([firstWaiting, secondWaiting])
  expect([firstResponse.status(), secondResponse.status()].sort()).toEqual([200, 412])
  const firstWon = firstResponse.status() === 200
  const winner = firstWon ? page : secondPage
  const loser = firstWon ? secondPage : page
  const winningCode = firstWon ? 'M-A-RESSOURCE' : 'M-A-CONFLIT'
  const losingCode = firstWon ? 'M-A-CONFLIT' : 'M-A-RESSOURCE'
  const staleResponse = firstWon ? secondResponse : firstResponse
  expect((await staleResponse.json()) as { code?: string }).toMatchObject({ code: 'VERSION_STALE' })
  await Promise.all([page.waitForLoadState('networkidle'), secondPage.waitForLoadState('networkidle')])
  await expect(winner.getByRole('heading', { name: `Ressource ${winningCode}`, exact: true })).toBeVisible()
  await expect(loser.locator('[name="code"]')).toHaveValue(losingCode)
  await expect(loser.getByText(/Commande refusée/).last()).toBeVisible()
  await loser.reload()
  await expect(loser.getByRole('heading', { name: `Ressource ${winningCode}`, exact: true })).toBeVisible()
  await secondPage.close()
  expect(errors).toEqual([])
})
