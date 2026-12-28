import { MoveResult, PlanProjection } from '@mespa/contracts'
import type { ContextePlanification, PlanOperation } from '@mespa/domain'
import {
  appendOutbox,
  creerCalendrier,
  creerGammePubliee,
  creerOF,
  creerPool,
  creerRessource,
  creerSection,
  creerSite,
  enTransaction,
  engagerVersionInitiale,
  libererOF,
} from '@mespa/persistence'
import { NextRequest } from 'next/server'
import type { Pool, PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as assignHttp } from '../app/api/v1/operations/[id]/assign/route'
import { POST as moveHttp } from '../app/api/v1/operations/[id]/move/route'
import { POST as lockHttp } from '../app/api/v1/operations/[id]/locks/route'
import { DELETE as unlockHttp } from '../app/api/v1/locks/[id]/route'
import { GET as planHttp } from '../app/api/v1/sections/[id]/plan/route'
import { GET as eventsHttp } from '../app/api/v1/sections/[id]/events/route'
import { headersSession } from './session-helper'

vi.mock('../lib/db', () => ({ getPool: () => pool }))

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)
const H = 3600
const HORIZON = 200 * H
const ORIGINE_MS = Date.UTC(2027, 0, 11, 7)
const ROUTE_NOW_MS = ORIGINE_MS - 80 * H * 1000
const instant = (seconds: number) => new Date(ORIGINE_MS + seconds * 1000)
const iso = (seconds: number) => instant(seconds).toISOString()

let pool: Pool

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(ROUTE_NOW_MS))
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

afterAll(async () => {
  await pool?.end()
  vi.useRealTimers()
})

interface World {
  siteId: string
  sectionId: string
  otherSectionId: string
  resourceId: string
  slotId: string
  userId: string
  secondUserId: string
}

async function createUser(client: PoolClient, siteId: string, role = 'ordonnanceur'): Promise<string> {
  const user = await client.query<{ id: string }>(
    `INSERT INTO mespa_user (email, display_name, password_hash)
     VALUES ($1, 'Test HTTP GNT-02', 'hash-fictif') RETURNING id`,
    [`gantt-http-${crypto.randomUUID()}@example.invalid`],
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

async function createWorld(): Promise<World> {
  return enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
    const sectionId = await creerSection(client, site.id, 'GNT-HTTP', 'Atelier HTTP GNT-02')
    const otherSectionId = await creerSection(client, site.id, 'GNT-AUTRE', 'Autre atelier')
    const { resourceId, slotId } = await creerRessource(client, sectionId, 'M-HTTP', 'Slot HTTP')
    const calendarId = await creerCalendrier(client, site.id, 'Calendrier HTTP', [])
    const cycle = await client.query<{ id: string }>(
      `INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, 'Continu') RETURNING id`,
      [calendarId],
    )
    await client.query(
      `INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local)
       VALUES ($1, $2, '00:00', '00:00')`,
      [cycle.rows[0]!.id, [1, 2, 3, 4, 5, 6, 7]],
    )
    await client.query(
      `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [calendarId, resourceId, cycle.rows[0]!.id, instant(-H), instant(HORIZON + H)],
    )
    const userId = await createUser(client, site.id)
    const secondUserId = await createUser(client, site.id, 'lecteur')
    return { siteId: site.id, sectionId, otherSectionId, resourceId, slotId, userId, secondUserId }
  })
}

async function createOperation(world: World, durationSeconds = 2 * H): Promise<PlanOperation> {
  const order = await creerOF(pool, world.sectionId, { quantity: 1, unit: 'piece' })
  const routing = await creerGammePubliee(pool, {
    siteId: world.siteId,
    articleCode: `ART-${crypto.randomUUID()}`,
    unit: 'piece',
    revisionCode: 'REV-HTTP',
    revisionVersion: 1,
    routingCode: 'ROUTING-HTTP',
    routingVersion: 1,
    steps: [{
      code: 'OP-HTTP',
      position: 1,
      quantityReference: 1,
      quantityUnit: 'piece',
      rawTimeSeconds: durationSeconds,
      rawTimeUnit: 'second',
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: true,
      pauseRule: 'AUCUNE',
      slotIds: [world.slotId],
      workforce: [],
      predecessors: [],
    }],
  })
  const released = await libererOF(pool, order.id, {
    routingId: routing.routingId,
    gammeRevision: 'REV-HTTP',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: new Date(ORIGINE_MS) })
  return {
    id: released.operationIds[0]!,
    orderId: order.id,
    durationSeconds,
    interruptible: true,
    predecessors: [],
    minDelaySeconds: 0,
    slotIds: [world.slotId],
    setupSeconds: 0,
    phaseDurations: { setup: 0, startup: 0, run: durationSeconds, unallocated: 0 },
    workforce: [],
    workforcePhases: [],
    started: false,
    urgent: false,
    createdSeconds: 0,
  }
}

function context(operation: PlanOperation, slotId: string): ContextePlanification {
  return {
    origineUtcMs: ORIGINE_MS,
    horizonSeconds: HORIZON,
    operations: [operation],
    slots: [{ id: slotId, windows: [{ start: 0, end: HORIZON }] }],
    workforcePools: [],
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: 0,
  }
}

async function engage(world: World, operation: PlanOperation) {
  await engagerVersionInitiale(pool, {
    sectionId: world.sectionId,
    acteurId: world.userId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Plan HTTP GNT-02',
    segments: [{ operationId: operation.id, slotId: world.slotId, startAt: instant(80 * H), endAt: instant(82 * H) }],
    contexte: context(operation, world.slotId),
  })
}

async function commandRequest(
  path: string,
  userId: string,
  body: unknown,
  version: number,
  key = crypto.randomUUID(),
  method = 'POST',
) {
  const headers = await headersSession(pool, userId, {
    'content-type': 'application/json',
    'if-match': `"plan-${version}"`,
    'idempotency-key': key,
  })
  return new NextRequest(`http://mespa.invalid${path}`, { method, headers, body: JSON.stringify(body) })
}

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, text: string): Promise<string> {
  const decoder = new TextDecoder()
  let received = ''
  let timeout: ReturnType<typeof setTimeout> | undefined
  const expiration = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error(`Événement ${text} non reçu : ${received}`)), 5000)
  })
  try {
    while (!received.includes(text)) {
      const { done, value } = await Promise.race([reader.read(), expiration])
      if (done) break
      received += decoder.decode(value, { stream: true })
    }
    return received
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

avecBase('GNT-02 · commandes HTTP réelles', () => {
  it('refuse les champs client, dérive la section et rejoue le déplacement exact', async () => {
    const world = await createWorld()
    const operation = await createOperation(world)
    await engage(world, operation)
    const path = `/api/v1/operations/${operation.id}/move`
    const forbidden = await moveHttp(await commandRequest(path, world.userId, {
      schemaVersion: 1,
      startAt: iso(81 * H),
      reason: 'Translation HTTP',
      sectionId: world.otherSectionId,
    }, 1), { params: Promise.resolve({ id: operation.id }) })
    expect(forbidden.status).toBe(422)
    const duration = await moveHttp(await commandRequest(path, world.userId, {
      schemaVersion: 1,
      startAt: iso(81 * H),
      reason: 'Translation HTTP',
      durationSeconds: 3600,
    }, 1), { params: Promise.resolve({ id: operation.id }) })
    expect(duration.status).toBe(422)
    const longReason = await moveHttp(await commandRequest(path, world.userId, {
      schemaVersion: 1,
      startAt: iso(81 * H),
      reason: 'x'.repeat(1001),
    }, 1), { params: Promise.resolve({ id: operation.id }) })
    expect(longReason.status).toBe(422)
    expect((await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM plan_version WHERE section_id = $1', [world.sectionId])).rows[0]!.count).toBe(1)

    vi.setSystemTime(new Date(ROUTE_NOW_MS + 873))
    const key = crypto.randomUUID()
    const body = { schemaVersion: 1, startAt: iso(81 * H), reason: 'Translation HTTP', lock: false }
    const moved = await moveHttp(await commandRequest(path, world.userId, body, 1, key), { params: Promise.resolve({ id: operation.id }) })
    expect(moved.status).toBe(200)
    const payload = MoveResult.parse(await moved.json())
    expect(payload).toMatchObject({ planVersion: 2, deltaSeconds: 3600, rejoue: false })
    expect(payload.segments[0]).toMatchObject({ startAt: iso(81 * H), endAt: iso(83 * H), slotId: world.slotId })
    const replay = await moveHttp(await commandRequest(path, world.userId, body, 1, key), { params: Promise.resolve({ id: operation.id }) })
    expect(replay.status).toBe(200)
    expect(MoveResult.parse(await replay.json()).rejoue).toBe(true)

    const projection = await planHttp(new NextRequest(
      `http://mespa.invalid/api/v1/sections/${world.sectionId}/plan?from=${encodeURIComponent(iso(0))}&to=${encodeURIComponent(iso(HORIZON))}&limit=1`,
      { headers: await headersSession(pool, world.userId) },
    ), { params: Promise.resolve({ id: world.sectionId }) })
    expect(projection.status).toBe(200)
    const plan = PlanProjection.parse(await projection.json())
    expect(plan.version).toBe(2)
    expect(plan.segments).toHaveLength(1)
    expect(plan.nextCursor).toBeUndefined()
    expect(plan.resources?.[0]).toMatchObject({ slotId: world.slotId, calendarKnown: true })
  })

  it('affecte sans durée client puis pose et retire un verrou versionné', async () => {
    const world = await createWorld()
    const operation = await createOperation(world)
    const assigned = await assignHttp(await commandRequest(`/api/v1/operations/${operation.id}/assign`, world.userId, {
      schemaVersion: 1,
      slotId: world.slotId,
      startAt: iso(80 * H),
      reason: 'Affectation HTTP confirmée',
      lock: false,
    }, 0), { params: Promise.resolve({ id: operation.id }) })
    expect(assigned.status).toBe(200)
    expect(MoveResult.parse(await assigned.json()).segments[0]).toMatchObject({ startAt: iso(80 * H), endAt: iso(82 * H) })

    const locked = await lockHttp(await commandRequest(`/api/v1/operations/${operation.id}/locks`, world.userId, {
      schemaVersion: 1,
      reason: 'Verrou HTTP motivé',
    }, 1), { params: Promise.resolve({ id: operation.id }) })
    expect(locked.status).toBe(201)
    const lock = await locked.json() as { lockId: string; planVersion: number }
    expect(lock.planVersion).toBe(1)
    const refused = await moveHttp(await commandRequest(`/api/v1/operations/${operation.id}/move`, world.userId, {
      schemaVersion: 1,
      startAt: iso(85 * H),
      reason: 'Translation sur verrou',
    }, 1), { params: Promise.resolve({ id: operation.id }) })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({
      code: 'CONFLICT',
      violations: [{ code: 'LOCK_CONFLICT', operationId: operation.id }],
    })

    const unlocked = await unlockHttp(await commandRequest(`/api/v1/locks/${lock.lockId}`, world.userId, {
      schemaVersion: 1,
      reason: 'Levée HTTP motivée',
    }, 1, crypto.randomUUID(), 'DELETE'), { params: Promise.resolve({ id: lock.lockId }) })
    expect(unlocked.status).toBe(200)
    const moved = await moveHttp(await commandRequest(`/api/v1/operations/${operation.id}/move`, world.userId, {
      schemaVersion: 1,
      startAt: iso(85 * H),
      reason: 'Translation après levée',
    }, 1), { params: Promise.resolve({ id: operation.id }) })
    expect(moved.status).toBe(200)
    expect(MoveResult.parse(await moved.json()).planVersion).toBe(2)
  })
})

avecBase('GNT-02 · flux HTTP à plusieurs abonnés et reprise', () => {
  it('délivre le même événement aux deux sessions, reprise sans doublon et reset sur curseur expiré', async () => {
    const world = await createWorld()
    const operation = await createOperation(world)
    await engage(world, operation)
    const params = { params: Promise.resolve({ id: world.sectionId }) }
    const url = `http://mespa.invalid/api/v1/sections/${world.sectionId}/events`
    const first = await eventsHttp(new NextRequest(url, { headers: await headersSession(pool, world.userId) }), params)
    const second = await eventsHttp(new NextRequest(url, { headers: await headersSession(pool, world.secondUserId) }), params)
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const firstReader = first.body!.getReader()
    const secondReader = second.body!.getReader()
    try {
      const [firstText, secondText] = await Promise.all([
        readUntil(firstReader, 'event: plan.committed'),
        readUntil(secondReader, 'event: plan.committed'),
      ])
      const firstId = /id: ([0-9]+)/.exec(firstText)?.[1]
      const secondId = /id: ([0-9]+)/.exec(secondText)?.[1]
      expect(firstId).toBeTruthy()
      expect(secondId).toBe(firstId)

      await enTransaction(pool, client => appendOutbox(client, world.sectionId, 'plan.committed', {
        schemaVersion: 1,
        planVersion: 2,
        scope: 'section',
        sectionId: world.sectionId,
      }))
      const resumeHeaders = await headersSession(pool, world.secondUserId, { 'last-event-id': firstId! })
      const resumed = await eventsHttp(new NextRequest(url, { headers: resumeHeaders }), params)
      const resumedReader = resumed.body!.getReader()
      try {
        const resumedText = await readUntil(resumedReader, '"planVersion":2')
        expect(resumedText).not.toContain(`id: ${firstId}\n`)
        expect(resumedText).toContain('event: plan.committed')
      } finally {
        await resumedReader.cancel()
      }

      const expiredHeaders = await headersSession(pool, world.userId, { 'last-event-id': '999999999' })
      const expired = await eventsHttp(new NextRequest(url, { headers: expiredHeaders }), params)
      const expiredReader = expired.body!.getReader()
      try {
        expect(await readUntil(expiredReader, 'event: plan.reset')).toContain('curseur expiré')
      } finally {
        await expiredReader.cancel()
      }
    } finally {
      await Promise.all([firstReader.cancel(), secondReader.cancel()])
    }
  })
})
