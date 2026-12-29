import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool, PoolClient } from 'pg'

import type { ContextePlanification, PlanOperation, PlageEffectif } from '@mespa/domain'
import { creerPool, enTransaction } from '../src/db.js'
import {
  affecterOperationInitiale,
  deplacerOperation,
  engagerVersionInitiale,
  lireVersions,
} from '../src/planning.js'
import {
  readEventsAfter,
  readGanttProjection,
  readLatestEventId,
} from '../src/gantt.js'
import { creerGammePubliee } from '../src/gammes.js'
import { creerOF, libererOF } from '../src/of.js'
import {
  creerCalendrier,
  creerPoolEffectif,
  creerRessource,
  creerSection,
  creerSite,
} from '../src/referentiels.js'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)
const H = 3600
const HORIZON = 200 * H
const ORIGINE_MS = Date.UTC(2027, 0, 11, 7)
const instant = (seconds: number) => new Date(ORIGINE_MS + seconds * 1000)
const iso = (seconds: number) => instant(seconds).toISOString()

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

afterAll(async () => {
  await pool?.end()
})

interface World {
  siteId: string
  sectionId: string
  resourceId: string
  slotId: string
  userId: string
}

async function createUser(client: PoolClient, siteId: string): Promise<string> {
  const user = await client.query<{ id: string }>(
    `INSERT INTO mespa_user (email, display_name, password_hash)
     VALUES ($1, 'Test GNT-02', 'hash-fictif') RETURNING id`,
    [`gantt-${crypto.randomUUID()}@example.invalid`],
  )
  const userId = user.rows[0]!.id
  const scope = await client.query<{ id: string }>(
    `INSERT INTO scope (kind, ref_id) VALUES ('site', $1)
     ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
    [siteId],
  )
  await client.query(
    'INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, $2, $3)',
    [userId, 'ordonnanceur', scope.rows[0]!.id],
  )
  return userId
}

async function assignCalendar(client: PoolClient, world: World, resourceId: string) {
  const calendarId = await creerCalendrier(client, world.siteId, 'Calendrier GNT-02', [])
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
}

async function createWorld(): Promise<World> {
  return enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
    const sectionId = await creerSection(client, site.id, 'GNT-02', 'Atelier GNT-02')
    const { resourceId, slotId } = await creerRessource(client, sectionId, 'M-GNT', 'Slot principal')
    const world = { siteId: site.id, sectionId, resourceId, slotId, userId: '' }
    await assignCalendar(client, world, resourceId)
    world.userId = await createUser(client, site.id)
    return world
  })
}

async function createOperation(
  world: World,
  slotId: string,
  durationSeconds = H,
  workforce: { poolId: string; count: number }[] = [],
): Promise<PlanOperation> {
  const order = await creerOF(pool, world.sectionId, { quantity: 1, unit: 'piece' })
  const routing = await creerGammePubliee(pool, {
    siteId: world.siteId,
    articleCode: `ART-${crypto.randomUUID()}`,
    unit: 'piece',
    revisionCode: 'REV-GNT',
    revisionVersion: 1,
    routingCode: 'ROUTING-GNT',
    routingVersion: 1,
    steps: [{
      code: 'OP-GNT',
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
      slotIds: [slotId],
      workforce: workforce.map(need => ({ poolId: need.poolId, setup: 0, startup: 0, run: need.count })),
      predecessors: [],
    }],
  })
  const released = await libererOF(pool, order.id, {
    routingId: routing.routingId,
    gammeRevision: 'REV-GNT',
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
    slotIds: [slotId],
    setupSeconds: 0,
    phaseDurations: { setup: 0, startup: 0, run: durationSeconds, unallocated: 0 },
    workforce: workforce.map(need => ({ poolId: need.poolId, count: need.count })),
    workforcePhases: workforce.map(need => ({ poolId: need.poolId, setup: 0, startup: 0, run: need.count })),
    started: false,
    urgent: false,
    createdSeconds: 0,
  }
}

function context(
  operations: PlanOperation[],
  slots: { id: string }[],
  workforcePools: PlageEffectif[] = [],
): ContextePlanification {
  return {
    origineUtcMs: ORIGINE_MS,
    horizonSeconds: HORIZON,
    operations,
    slots: slots.map(slot => ({ id: slot.id, windows: [{ start: 0, end: HORIZON }] })),
    workforcePools,
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: 0,
  }
}

async function engage(world: World, ctx: ContextePlanification, segments: { operationId: string; slotId: string; start: number; end: number }[]) {
  return engagerVersionInitiale(pool, {
    sectionId: world.sectionId,
    acteurId: world.userId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Plan initial GNT-02',
    segments: segments.map(segment => ({
      operationId: segment.operationId,
      slotId: segment.slotId,
      startAt: instant(segment.start),
      endAt: instant(segment.end),
    })),
    contexte: ctx,
  })
}

avecBase('GNT-02 · projection active bornée et SSE non destructif', () => {
  it('pagina la version active sans repli sur l’historique et sert deux abonnés', async () => {
    const world = await createWorld()
    const other = await enTransaction(pool, client => creerRessource(client, world.sectionId, 'M-SANS-CAL', 'Capacité inconnue'))
    const opA = await createOperation(world, world.slotId, 2 * H)
    const opB = await createOperation(world, world.slotId, H)
    const ctx = context([opA, opB], [{ id: world.slotId }, { id: other.slotId }])
    const empty = await readGanttProjection(pool, {
      sectionId: world.sectionId,
      actorId: world.userId,
      from: iso(0),
      to: iso(HORIZON),
      referenceDate: new Date(ORIGINE_MS),
      limit: 1,
    })
    expect(empty.version).toBe(0)
    expect(empty.unplaced).toHaveLength(2)
    expect(empty.operations).toHaveLength(2)
    expect(empty.resources).toHaveLength(2)
    expect(empty.slotLoads.find(load => load.slotId === other.slotId)).toMatchObject({ capacityState: 'unknown', availableSeconds: null })

    await engage(world, ctx, [
      { operationId: opA.id, slotId: world.slotId, start: 80 * H, end: 81 * H },
      { operationId: opA.id, slotId: world.slotId, start: 82 * H, end: 83 * H },
      { operationId: opB.id, slotId: world.slotId, start: 90 * H, end: 91 * H },
    ])
    const first = await readGanttProjection(pool, {
      sectionId: world.sectionId,
      actorId: world.userId,
      from: iso(0),
      to: iso(HORIZON),
      referenceDate: new Date(ORIGINE_MS),
      limit: 2,
    })
    expect(first.version).toBe(1)
    expect(first.segments).toHaveLength(2)
    expect(first.nextCursor).toBeTruthy()
    const second = await readGanttProjection(pool, {
      sectionId: world.sectionId,
      actorId: world.userId,
      from: iso(0),
      to: iso(HORIZON),
      referenceDate: new Date(ORIGINE_MS),
      limit: 2,
      cursor: first.nextCursor,
    })
    expect(second.segments).toHaveLength(1)
    expect(second.nextCursor).toBeUndefined()

    await deplacerOperation(pool, {
      sectionId: world.sectionId,
      acteurId: world.userId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      motif: 'Translation GNT-02',
      operationId: opA.id,
      nouveauDebut: instant(81 * H),
      versionAttendue: 1,
      contexte: ctx,
    })
    const moved = await readGanttProjection(pool, {
      sectionId: world.sectionId,
      actorId: world.userId,
      from: iso(0),
      to: iso(HORIZON),
      referenceDate: new Date(ORIGINE_MS),
      limit: 2,
    })
    const movedSecond = await readGanttProjection(pool, {
      sectionId: world.sectionId,
      actorId: world.userId,
      from: iso(0),
      to: iso(HORIZON),
      referenceDate: new Date(ORIGINE_MS),
      limit: 2,
      cursor: moved.nextCursor,
    })
    const active = [...moved.segments, ...movedSecond.segments]
    expect(moved.version).toBe(2)
    expect(active).toHaveLength(3)
    expect(active.filter(segment => segment.operationId === opA.id).map(segment => segment.startAt)).toEqual([iso(81 * H), iso(83 * H)])
    expect(active.some(segment => segment.startAt === iso(80 * H))).toBe(false)
    expect((await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM plan_segment s JOIN plan_version v ON v.id = s.version_id WHERE v.section_id = $1',
      [world.sectionId],
    )).rows[0]!.count).toBe(6)

    const beforeReferenceChange = await readGanttProjection(pool, {
      sectionId: world.sectionId,
      actorId: world.userId,
      from: iso(0),
      to: iso(HORIZON),
      referenceDate: new Date(ORIGINE_MS),
      limit: 1,
    })
    await pool.query('UPDATE resource SET code = $2 WHERE id = $1', [world.resourceId, 'M-REVISION-CHANGE'])
    await expect(readGanttProjection(pool, {
      sectionId: world.sectionId,
      actorId: world.userId,
      from: iso(0),
      to: iso(HORIZON),
      referenceDate: new Date(ORIGINE_MS),
      limit: 1,
      cursor: beforeReferenceChange.nextCursor,
    })).rejects.toMatchObject({ code: 'REVISION_STALE' })

    const operationOnly = await readGanttProjection(pool, {
      sectionId: world.sectionId,
      actorId: world.userId,
      from: iso(150 * H),
      to: iso(151 * H),
      referenceDate: new Date(ORIGINE_MS),
      operationId: opA.id,
      limit: 100,
    })
    expect(operationOnly.segments).toHaveLength(2)
    expect(operationOnly.operationComplete).toBe(true)

    const firstSubscriber = await enTransaction(pool, client => readEventsAfter(client, world.sectionId, 0))
    const secondSubscriber = await enTransaction(pool, client => readEventsAfter(client, world.sectionId, 0))
    expect(secondSubscriber.map(event => event.id)).toEqual(firstSubscriber.map(event => event.id))
    expect(firstSubscriber.length).toBeGreaterThanOrEqual(2)
    const latest = await enTransaction(pool, client => readLatestEventId(client))
    const replayed = await enTransaction(pool, client => readEventsAfter(client, world.sectionId, firstSubscriber[0]!.id))
    expect(replayed.every(event => event.id > firstSubscriber[0]!.id && event.id <= latest)).toBe(true)
  })
})

avecBase('GNT-02 · affectation initiale transactionnelle', () => {
  it('calcule la fin côté serveur, rejeue le reçu et refuse slot inéligible et version périmée', async () => {
    const world = await createWorld()
    const other = await enTransaction(pool, client => creerRessource(client, world.sectionId, 'M-AUTRE', 'Autre slot'))
    const operation = await createOperation(world, world.slotId, 2 * H)
    const ctx = context([operation], [{ id: world.slotId }, { id: other.slotId }])
    const command = {
      sectionId: world.sectionId,
      acteurId: world.userId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      motif: 'Affectation initiale confirmée',
      operationId: operation.id,
      slotId: world.slotId,
      nouveauDebut: instant(80 * H),
      versionAttendue: 0,
      contexte: ctx,
    }
    const assigned = await affecterOperationInitiale(pool, command)
    expect(assigned.version).toBe(1)
    expect(assigned.segments[0]).toMatchObject({ startAt: iso(80 * H), endAt: iso(82 * H), slotId: world.slotId })
    const replay = await affecterOperationInitiale(pool, command)
    expect(replay).toMatchObject({ version: 1, rejoue: true })
    expect(await lireVersions(pool, world.sectionId)).toHaveLength(1)
    await expect(affecterOperationInitiale(pool, {
      ...command,
      cleIdempotence: crypto.randomUUID(),
      slotId: other.slotId,
      versionAttendue: 1,
    })).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(affecterOperationInitiale(pool, {
      ...command,
      cleIdempotence: crypto.randomUUID(),
      versionAttendue: 0,
    })).rejects.toMatchObject({ code: 'VERSION_STALE' })
    expect(await lireVersions(pool, world.sectionId)).toHaveLength(1)
  })
})

avecBase('GNT-02 · contexte vivant dans la transaction', () => {
  it('relit le contexte après verrou de section et refuse un effectif devenu insuffisant', async () => {
    const world = await createWorld()
    const other = await enTransaction(pool, client => creerRessource(client, world.sectionId, 'M-EFFECTIF', 'Second slot'))
    const poolId = await enTransaction(pool, async client => {
      const id = await creerPoolEffectif(client, world.sectionId, 'EQUIPE-GNT')
      await client.query(
        'INSERT INTO staffing_window (pool_id, start_at, end_at, headcount) VALUES ($1, $2, $3, 1)',
        [id, instant(0), instant(HORIZON)],
      )
      return id
    })
    const opA = await createOperation(world, world.slotId, H, [{ poolId, count: 1 }])
    const opB = await createOperation(world, other.slotId, H, [{ poolId, count: 1 }])
    const initialContext = context([opA, opB], [{ id: world.slotId }, { id: other.slotId }], [
      { poolId, start: 0, end: HORIZON, headcount: 1 },
    ])
    await engage(world, initialContext, [
      { operationId: opA.id, slotId: world.slotId, start: 80 * H, end: 81 * H },
      { operationId: opB.id, slotId: other.slotId, start: 90 * H, end: 91 * H },
    ])
    await pool.query('UPDATE staffing_window SET headcount = 0 WHERE pool_id = $1', [poolId])
    let calls = 0
    await expect(deplacerOperation(pool, {
      sectionId: world.sectionId,
      acteurId: world.userId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      motif: 'Translation concurrente GNT-02',
      operationId: opB.id,
      nouveauDebut: instant(80 * H),
      versionAttendue: 1,
      contexte: async client => {
        calls += 1
        const current = await client.query<{ headcount: number }>('SELECT headcount FROM staffing_window WHERE pool_id = $1', [poolId])
        return context([opA, opB], [{ id: world.slotId }, { id: other.slotId }], [
          { poolId, start: 0, end: HORIZON, headcount: current.rows[0]!.headcount },
        ])
      },
    })).rejects.toMatchObject({
      code: 'CONFLICT',
      violations: expect.arrayContaining([expect.objectContaining({ code: 'WORKFORCE_CAPACITY' })]),
    })
    expect(calls).toBe(1)
    expect(await lireVersions(pool, world.sectionId)).toHaveLength(1)
  })
})
