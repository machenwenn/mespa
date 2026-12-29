import { totpAt } from '@mespa/application'
import { creerPool, creerSessionAuth, listerUtilisateursAdmin } from '@mespa/persistence'
import type { Pool } from 'pg'
import { NextRequest, NextResponse } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as bootstrapHttp } from '../app/api/v1/auth/bootstrap/route'
import { GET as csrfHttp } from '../app/api/v1/auth/csrf/route'
import { POST as loginHttp } from '../app/api/v1/auth/login/route'
import { POST as logoutHttp } from '../app/api/v1/auth/logout/route'
import { POST as mfaHttp } from '../app/api/v1/auth/mfa/route'
import { POST as calendarPreviewHttp } from '../app/api/v1/administration/calendar-preview/route'
import { POST as commandHttp } from '../app/api/v1/administration/commands/route'
import { POST as releasePreviewHttp } from '../app/api/v1/administration/release-preview/route'
import { COOKIE_CSRF, HEADER_CSRF } from '../lib/csrf'
import { COOKIE_MFA_PENDING, COOKIE_SESSION } from '../lib/session'
import { SESSION_SECRET } from './session-helper'

vi.mock('../lib/db', () => ({ getPool: () => pool }))

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)
const ORIGIN = 'http://mespa.invalid'
const PASSWORD = 'mot-de-passe-FICTIF-HTTP-026'
const BOOTSTRAP = {
  schemaVersion: 1,
  email: 'admin-http@example.invalid',
  displayName: 'Administratrice HTTP fictive',
  password: PASSWORD,
  siteCode: 'SITE-HTTP-026',
  timezone: 'Europe/Paris',
}

type Handler = (req: NextRequest) => Promise<NextResponse>
type CommandResult = { rejoue: boolean; simulationsInvalidees: number }

let pool: Pool
let csrfToken = ''
let adminCookie = ''
let adminId = ''
let siteId = ''
let sectionA = ''
let sectionB = ''
let resourceId = ''
let slotId = ''
let limitedId = ''
let limitedVersion = 1
let limitedCookie = ''
let operationId = ''
let operationVersion = 1

beforeAll(async () => {
  if (!URL) return
  process.env.MESPA_SESSION_SECRET = SESSION_SECRET
  pool = creerPool(URL)
  await pool.query('TRUNCATE site CASCADE')
  await pool.query('TRUNCATE mespa_user CASCADE')
  const response = await csrfHttp(new NextRequest('http://mespa.invalid/api/v1/auth/csrf'))
  expect(response.status).toBe(200)
  csrfToken = (await response.json() as { token: string }).token
  expect(response.cookies.get(COOKIE_CSRF)?.value).toBe(csrfToken)
})

afterAll(async () => {
  await pool?.end()
})

async function post(
  handler: Handler,
  path: string,
  body: unknown,
  options: { cookie?: string; csrf?: boolean; origin?: string; key?: string } = {},
): Promise<NextResponse> {
  const cookie = options.cookie ?? ''
  const headers = new Headers({ 'content-type': 'application/json' })
  if (options.csrf !== false) {
    headers.set('cookie', `${cookie}${cookie ? '; ' : ''}${COOKIE_CSRF}=${csrfToken}`)
    headers.set(HEADER_CSRF, csrfToken)
    headers.set('origin', options.origin ?? ORIGIN)
  } else if (cookie) {
    headers.set('cookie', cookie)
  }
  if (options.key) headers.set('idempotency-key', options.key)
  return handler(new NextRequest(`${ORIGIN}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  }))
}

async function json<T>(response: NextResponse): Promise<T> {
  return await response.json() as T
}

async function command<T extends object>(
  body: unknown,
  options: { cookie?: string; csrf?: boolean; origin?: string; key?: string } = {},
): Promise<{ response: NextResponse; payload: { result: T & CommandResult; code?: string; detail?: string; issues?: unknown[] } }> {
  const response = await post(commandHttp, '/api/v1/administration/commands', body, {
    cookie: options.cookie ?? adminCookie,
    csrf: options.csrf,
    origin: options.origin,
    key: options.key === undefined ? crypto.randomUUID() : options.key,
  })
  return { response, payload: await json<{ result: T & CommandResult; code?: string; detail?: string; issues?: unknown[] }>(response) }
}

function responseCookie(response: NextResponse, name: string): string {
  const value = response.cookies.get(name)?.value
  expect(value).toBeTruthy()
  return `${name}=${value}`
}

avecBase('MES-026 · contrats HTTP réels avec PostgreSQL', () => {
  it('amorce une seule fois, refuse le CSRF absent et termine le MFA avant de créer une session', async () => {
    const reused = await csrfHttp(new NextRequest('http://mespa.invalid/api/v1/auth/csrf', {
      headers: { cookie: `${COOKIE_CSRF}=${csrfToken}` },
    }))
    expect((await json<{ token: string }>(reused)).token).toBe(csrfToken)
    const sansCsrf = await post(bootstrapHttp, '/api/v1/auth/bootstrap', BOOTSTRAP, { csrf: false })
    expect(sansCsrf.status).toBe(403)
    expect((await pool.query('SELECT count(*)::int AS n FROM mespa_user')).rows[0]!.n).toBe(0)

    const bootstrap = await post(bootstrapHttp, '/api/v1/auth/bootstrap', BOOTSTRAP)
    expect(bootstrap.status).toBe(201)
    const enrolled = await json<{ status: string; userId: string; siteId: string; mfaSecret: string }>(bootstrap)
    expect(enrolled.status).toBe('MFA_ENROLLMENT_REQUIRED')
    adminId = enrolled.userId
    siteId = enrolled.siteId
    const pendingCookie = responseCookie(bootstrap, COOKIE_MFA_PENDING)

    const second = await post(bootstrapHttp, '/api/v1/auth/bootstrap', { ...BOOTSTRAP, email: 'second@example.invalid' })
    expect(second.status).toBe(409)
    expect((await pool.query('SELECT count(*)::int AS n FROM mespa_user')).rows[0]!.n).toBe(1)

    const validCode = totpAt(enrolled.mfaSecret, Date.now())
    const wrongCode = String((Number(validCode) + 1) % 1_000_000).padStart(6, '0')
    const refused = await post(mfaHttp, '/api/v1/auth/mfa', { schemaVersion: 1, code: wrongCode }, { cookie: pendingCookie })
    expect(refused.status).toBe(401)
    const mfa = await post(mfaHttp, '/api/v1/auth/mfa', { schemaVersion: 1, code: validCode }, { cookie: pendingCookie })
    expect(mfa.status).toBe(200)
    expect((await json<{ status: string }>(mfa)).status).toBe('AUTHENTICATED')
    adminCookie = responseCookie(mfa, COOKIE_SESSION)
    const replayPending = await post(mfaHttp, '/api/v1/auth/mfa', { schemaVersion: 1, code: validCode }, { cookie: pendingCookie })
    expect(replayPending.status).toBe(401)
  })

  it('exige session, CSRF, origine et clé, puis rejoue exactement la même commande', async () => {
    const body = {
      schemaVersion: 1,
      kind: 'section.create',
      reason: 'Création HTTP de la section A',
      siteId,
      code: 'SECTION-HTTP-A',
      name: 'Atelier HTTP A',
    }
    expect((await command(body, { cookie: '' })).response.status).toBe(401)
    expect((await command(body, { csrf: false })).response.status).toBe(403)
    expect((await command(body, { origin: 'https://attaquant.invalid' })).response.status).toBe(403)
    expect((await command({ ...body, champInattendu: true })).response.status).toBe(422)
    expect((await command(body, { key: '' })).response.status).toBe(428)

    const key = crypto.randomUUID()
    const first = await command<{ sectionId: string; version: number }>(body, { key })
    expect(first.response.status).toBe(200)
    expect(first.payload.result.rejoue).toBe(false)
    sectionA = first.payload.result.sectionId
    const replay = await command<{ sectionId: string; version: number }>(body, { key })
    expect(replay.response.status).toBe(200)
    expect(replay.payload.result).toMatchObject({ sectionId: sectionA, rejoue: true })
    expect((await pool.query('SELECT count(*)::int AS n FROM section WHERE id = $1', [sectionA])).rows[0]!.n).toBe(1)
    const conflict = await command(body, { key, origin: ORIGIN })
    expect(conflict.response.status).toBe(200)
    const changed = await command({ ...body, reason: 'Contenu différent avec la même clé' }, { key })
    expect(changed.response.status).toBe(409)
    expect(changed.payload.code).toBe('IDEMPOTENCY_CONFLICT')

    const second = await command<{ sectionId: string }>({ ...body, code: 'SECTION-HTTP-B', name: 'Atelier HTTP B', reason: 'Création section B' })
    expect(second.response.status).toBe(200)
    sectionB = second.payload.result.sectionId
  })

  it('accepte plusieurs slots et refuse version périmée, hors portée et disparition du dernier admin global', async () => {
    const created = await command<{ resourceId: string; slotIds: string[]; version: number }>({
      schemaVersion: 1,
      kind: 'resource.create',
      reason: 'Machine HTTP à deux slots',
      sectionId: sectionA,
      code: 'M-HTTP-A',
      resourceKind: 'machine',
      slots: [{ label: 'Slot HTTP 1' }, { label: 'Slot HTTP 2' }],
    })
    expect(created.response.status).toBe(200)
    resourceId = created.payload.result.resourceId
    slotId = created.payload.result.slotIds[0]!
    expect(created.payload.result.slotIds).toHaveLength(2)

    const stale = await command({
      schemaVersion: 1,
      kind: 'resource.update',
      reason: 'Ancien onglet HTTP',
      resourceId,
      expectedVersion: 99,
      code: 'M-HTTP-STALE',
    })
    expect(stale.response.status).toBe(412)
    expect(stale.payload.code).toBe('VERSION_STALE')
    expect((await pool.query('SELECT code FROM resource WHERE id = $1', [resourceId])).rows[0]!.code).toBe('M-HTTP-A')

    const limited = await command<{ userId: string; version: number }>({
      schemaVersion: 1,
      kind: 'user.create',
      reason: 'Administrateur HTTP limité à A',
      email: 'admin-section-http@example.invalid',
      displayName: 'Admin section HTTP',
      password: 'mot-de-passe-FICTIF-LIMITE-026',
      roleCode: 'admin',
      scope: { kind: 'section', refId: sectionA },
    })
    expect(limited.response.status).toBe(200)
    limitedId = limited.payload.result.userId
    limitedVersion = limited.payload.result.version
    const session = await creerSessionAuth(pool, {
      userId: limitedId,
      secret: SESSION_SECRET,
      purpose: 'session',
      ttlSeconds: 3600,
    })
    limitedCookie = `${COOKIE_SESSION}=${session.token}`

    const outside = await command({
      schemaVersion: 1,
      kind: 'resource.create',
      reason: 'Écriture hors portée HTTP',
      sectionId: sectionB,
      code: 'M-HTTP-INTERDITE',
      resourceKind: 'machine',
      slots: [{ label: 'Slot interdit' }],
    }, { cookie: limitedCookie })
    expect(outside.response.status).toBe(403)
    expect((await pool.query("SELECT count(*)::int AS n FROM resource WHERE code = 'M-HTTP-INTERDITE'")).rows[0]!.n).toBe(0)

    const granted = await command<{ version: number }>({
      schemaVersion: 1,
      kind: 'user.role.grant',
      reason: 'Attribution HTTP versionnée',
      userId: limitedId,
      expectedVersion: limitedVersion,
      roleCode: 'lecteur',
      scope: { kind: 'section', refId: sectionA },
    })
    expect(granted.response.status).toBe(200)
    expect(granted.payload.result.version).toBe(limitedVersion + 1)
    const staleGrant = await command({
      schemaVersion: 1,
      kind: 'user.role.grant',
      reason: 'Attribution HTTP sur ancien onglet',
      userId: limitedId,
      expectedVersion: limitedVersion,
      roleCode: 'lecteur',
      scope: { kind: 'section', refId: sectionA },
    })
    expect(staleGrant.response.status).toBe(412)
    limitedVersion = granted.payload.result.version
    const revoked = await command<{ version: number }>({
      schemaVersion: 1,
      kind: 'user.role.revoke',
      reason: 'Révocation HTTP versionnée',
      userId: limitedId,
      expectedVersion: limitedVersion,
      roleCode: 'lecteur',
      scope: { kind: 'section', refId: sectionA },
    })
    expect(revoked.response.status).toBe(200)
    expect(revoked.payload.result.version).toBe(limitedVersion + 1)
    const staleRevoke = await command({
      schemaVersion: 1,
      kind: 'user.role.revoke',
      reason: 'Révocation HTTP sur ancien onglet',
      userId: limitedId,
      expectedVersion: limitedVersion,
      roleCode: 'lecteur',
      scope: { kind: 'section', refId: sectionA },
    })
    expect(staleRevoke.response.status).toBe(412)
    limitedVersion = revoked.payload.result.version
    const revokedAccess = await command({
      schemaVersion: 1,
      kind: 'site.create',
      reason: 'Ancienne session après révocation du rôle',
      code: 'INTERDIT-ROLE-REVOQUE',
      timezone: 'Europe/Paris',
    }, { cookie: limitedCookie })
    expect(revokedAccess.response.status).toBe(401)
    expect((await pool.query("SELECT count(*)::int AS n FROM site WHERE code = 'INTERDIT-ROLE-REVOQUE'")).rows[0]!.n).toBe(0)
    const revocationAudit = await pool.query(
      "SELECT motive, payload FROM audit_event WHERE action = 'user.role.revoke' AND entity_id = $1 ORDER BY id DESC LIMIT 1",
      [limitedId],
    )
    expect(revocationAudit.rows[0]).toMatchObject({
      motive: 'Révocation HTTP versionnée',
      payload: { roleCode: 'lecteur', scope: { kind: 'section', refId: sectionA } },
    })

    const lastGlobal = await command({
      schemaVersion: 1,
      kind: 'user.disable',
      reason: 'Tentative de suppression du dernier admin global',
      userId: adminId,
      expectedVersion: 2,
      disabled: true,
    })
    expect(lastGlobal.response.status).toBe(409)
    expect((await pool.query('SELECT disabled_at FROM mespa_user WHERE id = $1', [adminId])).rows[0]!.disabled_at).toBeNull()

    const filtered = await listerUtilisateursAdmin(pool, adminId, sectionA)
    expect(filtered.find(user => user.userId === limitedId)?.assignments.every(assignment => assignment.scope.refId !== sectionB)).toBe(true)
  })

  it('calcule un aperçu de nuit sans écrire audit ou outbox et rejette une date inexistante', async () => {
    const calendar = await command<{ calendarId: string; cycleIds: string[] }>({
      schemaVersion: 1,
      kind: 'calendar.create',
      reason: 'Calendrier de nuit HTTP',
      siteId,
      label: 'Nuit HTTP',
      cycles: [{ label: 'Nuit', shifts: [{ daysOfWeek: [1, 2, 3, 4, 5, 6, 7], startLocal: '22:00', endLocal: '06:00' }] }],
      exceptions: [],
    })
    expect(calendar.response.status).toBe(200)
    const calendarId = calendar.payload.result.calendarId
    const cycleId = calendar.payload.result.cycleIds[0]!
    const assigned = await command({
      schemaVersion: 1,
      kind: 'calendar.assign',
      reason: 'Affectation HTTP de la machine A',
      calendarId,
      cycleId,
      resourceId,
      fromAt: '2027-01-11T00:00:00Z',
      toAt: '2027-01-14T00:00:00Z',
    })
    expect(assigned.response.status).toBe(200)
    const workforce = await command<{ poolId: string }>({
      schemaVersion: 1,
      kind: 'workforce.create',
      reason: 'Effectif HTTP de nuit',
      sectionId: sectionA,
      code: 'EQUIPE-HTTP-NUIT',
      windows: [{ startAt: '2027-01-11T21:00:00Z', endAt: '2027-01-12T05:00:00Z', headcount: 2 }],
    })
    expect(workforce.response.status).toBe(200)

    const before = await pool.query('SELECT (SELECT count(*)::int FROM audit_event) AS audit, (SELECT count(*)::int FROM outbox_message) AS outbox')
    const preview = await post(calendarPreviewHttp, '/api/v1/administration/calendar-preview', {
      schemaVersion: 1,
      sectionId: sectionA,
      resourceId,
      poolId: workforce.payload.result.poolId,
      date: '2027-01-12',
    }, { cookie: adminCookie })
    expect(preview.status).toBe(200)
    const result = await json<{ result: { slots: { intervals: { status: string }[] }[] } }>(preview)
    expect(result.result.slots[0]?.intervals.length).toBeGreaterThan(0)
    expect(result.result.slots[0]?.intervals.some(interval => interval.status === 'OUVERT')).toBe(true)
    const after = await pool.query('SELECT (SELECT count(*)::int FROM audit_event) AS audit, (SELECT count(*)::int FROM outbox_message) AS outbox')
    expect(after.rows[0]).toEqual(before.rows[0])

    const invalid = await post(calendarPreviewHttp, '/api/v1/administration/calendar-preview', {
      schemaVersion: 1,
      sectionId: sectionA,
      resourceId,
      poolId: workforce.payload.result.poolId,
      date: '2027-02-30',
    }, { cookie: adminCookie })
    expect(invalid.status).toBe(422)
  })

  it('exige les durées, prévisualise sans figer puis libère et corrigue un avancement versionné', async () => {
    const step = {
      code: 'OP-HTTP-10',
      position: 1,
      quantityReference: 1,
      quantityUnit: 'piece',
      rawTimeSeconds: 7200,
      rawTimeUnit: 'second',
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: false,
      pauseRule: 'AUCUNE',
      slotIds: [slotId],
      workforce: [],
      predecessors: [],
    }
    const draftBody = {
      schemaVersion: 1,
      kind: 'routing.draft',
      reason: 'Brouillon HTTP explicite',
      siteId,
      articleCode: 'ART-HTTP-026',
      unit: 'piece',
      revisionCode: 'REV-HTTP-1',
      revisionVersion: 1,
      routingCode: 'GAM-HTTP-026',
      routingVersion: 1,
      steps: [step],
    }
    const missingDuration: Record<string, unknown> = { ...step }
    delete missingDuration.setupSeconds
    const missing = await command({ ...draftBody, steps: [missingDuration] })
    expect(missing.response.status).toBe(422)

    const draft = await command<{ routingId: string; articleRevisionId: string; lockVersion: number }>(draftBody)
    expect(draft.response.status).toBe(200)
    const stalePublish = await command({
      schemaVersion: 1,
      kind: 'routing.publish',
      reason: 'Publication HTTP sur ancien onglet',
      routingId: draft.payload.result.routingId,
      expectedVersion: draft.payload.result.lockVersion + 1,
    })
    expect(stalePublish.response.status).toBe(412)
    expect(stalePublish.payload.code).toBe('VERSION_STALE')
    expect((await pool.query('SELECT status FROM routing WHERE id = $1', [draft.payload.result.routingId])).rows[0]!.status).toBe('DRAFT')
    const published = await command({
      schemaVersion: 1,
      kind: 'routing.publish',
      reason: 'Publication HTTP immuable',
      routingId: draft.payload.result.routingId,
      expectedVersion: draft.payload.result.lockVersion,
    })
    expect(published.response.status).toBe(200)
    const order = await command<{ workOrderId: string; version: number }>({
      schemaVersion: 1,
      kind: 'work-order.create',
      reason: 'Création HTTP de l’OF',
      sectionId: sectionA,
      articleRevisionId: draft.payload.result.articleRevisionId,
      quantity: 1,
      unit: 'piece',
      externalRef: { source: 'ERP-TEST', number: 'OF-HTTP-026' },
    })
    expect(order.response.status).toBe(200)
    const workOrderId = order.payload.result.workOrderId

    const before = await pool.query('SELECT (SELECT count(*)::int FROM audit_event) AS audit, (SELECT count(*)::int FROM work_order_snapshot) AS snapshots')
    const preview = await post(releasePreviewHttp, '/api/v1/administration/release-preview', {
      schemaVersion: 1,
      workOrderId,
    }, { cookie: adminCookie })
    expect(preview.status).toBe(200)
    expect((await json<{ result: { totalSeconds: number } }>(preview)).result.totalSeconds).toBe(7200)
    const after = await pool.query('SELECT (SELECT count(*)::int FROM audit_event) AS audit, (SELECT count(*)::int FROM work_order_snapshot) AS snapshots')
    expect(after.rows[0]).toEqual(before.rows[0])

    const unconfirmed = await command({
      schemaVersion: 1,
      kind: 'work-order.release',
      reason: 'Libération HTTP sans confirmation',
      workOrderId,
      expectedVersion: order.payload.result.version,
      confirmation: false,
    })
    expect(unconfirmed.response.status).toBe(422)
    const released = await command<{ operationIds: string[]; totalSeconds: number }>({
      schemaVersion: 1,
      kind: 'work-order.release',
      reason: 'Libération HTTP confirmée',
      workOrderId,
      expectedVersion: order.payload.result.version,
      confirmation: true,
    })
    expect(released.response.status).toBe(200)
    expect(released.payload.result.totalSeconds).toBe(7200)
    operationId = released.payload.result.operationIds[0]!

    const progress = await command<{ version: number; remainingSeconds: number; origin: string }>({
      schemaVersion: 1,
      kind: 'work-order.progress',
      reason: 'Avancement HTTP calculé',
      operationId,
      expectedVersion: 1,
      quantityConforme: 0.25,
      at: '2027-01-12T08:00:00Z',
      completedPhases: [],
    })
    expect(progress.response.status).toBe(200)
    expect(progress.payload.result).toMatchObject({ remainingSeconds: 5400, origin: 'quantite-restante', version: 2 })
    operationVersion = progress.payload.result.version
    const corrected = await command<{ remainingSeconds: number; origin: string }>({
      schemaVersion: 1,
      kind: 'work-order.progress',
      reason: 'Correction HTTP validée et motivée',
      operationId,
      expectedVersion: operationVersion,
      quantityConforme: 0.25,
      resteAFaire: 900,
      at: '2027-01-12T09:00:00Z',
      completedPhases: [],
    })
    expect(corrected.response.status).toBe(200)
    expect(corrected.payload.result).toMatchObject({ remainingSeconds: 900, origin: 'reste-valide' })
    const stale = await command({
      schemaVersion: 1,
      kind: 'work-order.progress',
      reason: 'Correction HTTP sur ancien onglet',
      operationId,
      expectedVersion: operationVersion,
      quantityConforme: 0.25,
      resteAFaire: 800,
      at: '2027-01-12T10:00:00Z',
      completedPhases: [],
    })
    expect(stale.response.status).toBe(412)
    expect((await pool.query('SELECT count(*)::int AS n FROM work_order_progress WHERE operation_id = $1', [operationId])).rows[0]!.n).toBe(2)
  })

  it('révoque la déconnexion, invalide un compte désactivé et uniformise les refus de connexion', async () => {
    const disabled = await command({
      schemaVersion: 1,
      kind: 'user.disable',
      reason: 'Désactivation HTTP du compte limité',
      userId: limitedId,
      expectedVersion: limitedVersion,
      disabled: true,
    })
    expect(disabled.response.status).toBe(200)
    expect((await command({ schemaVersion: 1, kind: 'site.create', reason: 'Session révoquée', code: 'INTERDIT', timezone: 'Europe/Paris' }, { cookie: limitedCookie })).response.status).toBe(401)

    const disabledLogin = await post(loginHttp, '/api/v1/auth/login', {
      schemaVersion: 1,
      email: 'admin-section-http@example.invalid',
      password: 'mot-de-passe-FICTIF-LIMITE-026',
    })
    const unknownLogin = await post(loginHttp, '/api/v1/auth/login', {
      schemaVersion: 1,
      email: 'inconnu-http@example.invalid',
      password: PASSWORD,
    })
    expect(disabledLogin.status).toBe(401)
    expect(unknownLogin.status).toBe(401)
    expect((await json<{ detail: string }>(disabledLogin)).detail).toBe((await json<{ detail: string }>(unknownLogin)).detail)

    const invalidLogout = await post(logoutHttp, '/api/v1/auth/logout', { schemaVersion: 1, extra: true }, { cookie: adminCookie })
    expect(invalidLogout.status).toBe(422)
    const logout = await post(logoutHttp, '/api/v1/auth/logout', { schemaVersion: 1 }, { cookie: adminCookie })
    expect(logout.status).toBe(200)
    expect((await command({ schemaVersion: 1, kind: 'site.create', reason: 'Ancienne session', code: 'INTERDIT', timezone: 'Europe/Paris' })).response.status).toBe(401)
    const secret = (await pool.query<{ mfa_secret: string }>('SELECT mfa_secret FROM mespa_user WHERE id = $1', [adminId])).rows[0]!.mfa_secret
    const login = await post(loginHttp, '/api/v1/auth/login', {
      schemaVersion: 1,
      email: BOOTSTRAP.email,
      password: PASSWORD,
      totpCode: totpAt(secret, Date.now()),
    })
    expect(login.status).toBe(200)
    adminCookie = responseCookie(login, COOKIE_SESSION)
    expect((await command<{ siteId: string }>({
      schemaVersion: 1,
      kind: 'site.create',
      reason: 'Nouvelle session après reconnexion',
      code: 'SITE-HTTP-SECOND',
      timezone: 'Europe/Paris',
    })).response.status).toBe(200)
  })
})
