import type { ContextePlanification, PlanOperation, PlanSegment } from '@mespa/domain'
import {
  creerCalendrier,
  creerGammePubliee,
  creerOF,
  creerRessource,
  creerSection,
  creerSite,
  enTransaction,
  engagerVersionInitiale,
  libererOF,
} from '@mespa/persistence'
import type { Pool, PoolClient } from 'pg'

export const H = 3600
export const HORIZON = 200 * H
export const ORIGINE_MS = Date.UTC(2027, 0, 7, 23)
export const instant = (seconds: number) => new Date(ORIGINE_MS + seconds * 1000)
export const iso = (seconds: number) => instant(seconds).toISOString()

export interface FixtureWorld {
  siteId: string
  sectionId: string
  resourceIds: string[]
  slotIds: string[]
  calendarIds: (string | null)[]
  userA: string
  userB: string
}

export interface RoutingFixture {
  routingId: string
  articleRevisionId: string
  revisionCode: string
  revisionVersion: number
}

export interface OperationFixture extends PlanOperation {
  code: string
}

async function createUser(client: PoolClient, siteId: string, label: string): Promise<string> {
  const user = await client.query<{ id: string }>(
    `INSERT INTO mespa_user (email, display_name, password_hash)
     VALUES ($1, $2, 'hash-fictif') RETURNING id`,
    [`${label}-${crypto.randomUUID()}@example.invalid`, `Session ${label} GNT-02`],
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

async function calendarDefinition(client: PoolClient, siteId: string, label: string) {
  const calendarId = await creerCalendrier(client, siteId, label, [])
  const cycle = await client.query<{ id: string }>(
    'INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, $2) RETURNING id',
    [calendarId, 'Continu'],
  )
  await client.query(
    `INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local)
     VALUES ($1, $2, '00:00', '00:00')`,
    [cycle.rows[0]!.id, [1, 2, 3, 4, 5, 6, 7]],
  )
  return { calendarId, cycleId: cycle.rows[0]!.id }
}

async function assignCalendar(client: PoolClient, siteId: string, resourceId: string, label: string): Promise<string> {
  const definition = await calendarDefinition(client, siteId, label)
  await client.query(
    `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [definition.calendarId, resourceId, definition.cycleId, instant(-H), instant(HORIZON + H)],
  )
  return definition.calendarId
}

export async function createFixtureWorld(
  pool: Pool,
  resourceCount: number,
  options: { sharedCalendar?: boolean; withoutCalendar?: number[] } = {},
): Promise<FixtureWorld> {
  return enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
    const sectionId = await creerSection(client, site.id, 'GNT-02-BROWSER', 'Atelier navigateur GNT-02')
    const userA = await createUser(client, site.id, 'A')
    const userB = await createUser(client, site.id, 'B')
    const world: FixtureWorld = {
      siteId: site.id,
      sectionId,
      resourceIds: [],
      slotIds: [],
      calendarIds: [],
      userA,
      userB,
    }
    let sharedCalendar: { calendarId: string; cycleId: string } | null = null
    if (options.sharedCalendar) sharedCalendar = await calendarDefinition(client, site.id, 'Calendrier partagé VUE')
    for (let index = 0; index < resourceCount; index += 1) {
      const { resourceId, slotId } = await creerRessource(client, sectionId, `M-${String(index).padStart(3, '0')}`, `Slot ${index}`)
      world.resourceIds.push(resourceId)
      world.slotIds.push(slotId)
      if (options.withoutCalendar?.includes(index)) {
        world.calendarIds.push(null)
      } else if (sharedCalendar) {
        await client.query(
          `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [sharedCalendar.calendarId, resourceId, sharedCalendar.cycleId, instant(-H), instant(HORIZON + H)],
        )
        world.calendarIds.push(sharedCalendar.calendarId)
      } else {
        world.calendarIds.push(await assignCalendar(client, site.id, resourceId, `Calendrier M-${index}`))
      }
    }
    return world
  })
}

export async function createRouting(
  pool: Pool,
  world: FixtureWorld,
  steps: {
    code: string
    durationSeconds: number
    slotIds: string[]
    interruptible?: boolean
    workforce?: { poolId: string; setup: number; startup: number; run: number }[]
  }[],
): Promise<RoutingFixture> {
  const suffix = crypto.randomUUID().slice(0, 8)
  const revisionCode = `REV-${suffix}`
  const routing = await creerGammePubliee(pool, {
    siteId: world.siteId,
    articleCode: `ART-${suffix}`,
    unit: 'piece',
    revisionCode,
    revisionVersion: 1,
    routingCode: `ROUTING-${suffix}`,
    routingVersion: 1,
    steps: steps.map((step, index) => ({
      code: step.code,
      position: index + 1,
      quantityReference: 1,
      quantityUnit: 'piece',
      rawTimeSeconds: step.durationSeconds,
      rawTimeUnit: 'second',
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: step.interruptible ?? true,
      pauseRule: 'AUCUNE',
      slotIds: step.slotIds,
      workforce: step.workforce ?? [],
      predecessors: [],
    })),
  })
  return {
    routingId: routing.routingId,
    articleRevisionId: routing.articleRevisionId,
    revisionCode,
    revisionVersion: 1,
  }
}

export async function createOrder(
  pool: Pool,
  world: FixtureWorld,
  routing: RoutingFixture,
  reference?: string,
) {
  const order = await creerOF(pool, world.sectionId, {
    quantity: 1,
    unit: 'piece',
    articleRevisionId: routing.articleRevisionId,
    dueAt: instant(150 * H),
    ref: reference ? { source: 'GNT-02', number: reference, observedAt: instant(0) } : undefined,
  })
  const released = await libererOF(pool, order.id, {
    routingId: routing.routingId,
    gammeRevision: routing.revisionCode,
    gammeVersion: routing.revisionVersion,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: instant(0) })
  return { orderId: order.id, operationIds: released.operationIds }
}

export function operationFixture(
  id: string,
  orderId: string,
  code: string,
  durationSeconds: number,
  slotIds: string[],
): OperationFixture {
  return {
    id,
    orderId,
    code,
    durationSeconds,
    interruptible: true,
    predecessors: [],
    minDelaySeconds: 0,
    slotIds,
    setupSeconds: 0,
    phaseDurations: { setup: 0, startup: 0, run: durationSeconds, unallocated: 0 },
    workforce: [],
    workforcePhases: [],
    started: false,
    urgent: false,
    createdSeconds: 0,
  }
}

export function planningContext(operations: PlanOperation[], slotIds: string[]): ContextePlanification {
  return {
    origineUtcMs: ORIGINE_MS,
    horizonSeconds: HORIZON,
    operations,
    slots: slotIds.map(slotId => ({ id: slotId, windows: [{ start: 0, end: HORIZON }] })),
    workforcePools: [],
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: 0,
  }
}

export async function engageFixture(
  pool: Pool,
  world: FixtureWorld,
  operations: PlanOperation[],
  segments: PlanSegment[],
) {
  return engagerVersionInitiale(pool, {
    sectionId: world.sectionId,
    acteurId: world.userA,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Plan initial navigateur GNT-02',
    segments: segments.map(segment => ({
      operationId: segment.operationId,
      slotId: segment.slotId,
      startAt: instant(segment.start),
      endAt: instant(segment.end),
      phases: segment.phases,
    })),
    contexte: planningContext(operations, world.slotIds),
  })
}

export async function createVueFixture(pool: Pool) {
  const world = await createFixtureWorld(pool, 200, { sharedCalendar: true })
  const groups = Array.from({ length: 7 }, (_, index) => world.slotIds.slice(index * 32, Math.min((index + 1) * 32, 200)))
  const routings = []
  for (const slotIds of groups) {
    routings.push(await createRouting(pool, world, ['OP-1', 'OP-2', 'OP-3', 'OP-4'].map(code => ({
      code,
      durationSeconds: H,
      slotIds,
      interruptible: true,
    }))))
  }
  const operations: OperationFixture[] = []
  const segments: PlanSegment[] = []
  for (let orderIndex = 0; orderIndex < 1250; orderIndex += 1) {
    const groupIndex = orderIndex % groups.length
    const slotIds = groups[groupIndex]!
    const localOrderIndex = Math.floor(orderIndex / groups.length)
    const order = await createOrder(pool, world, routings[groupIndex]!, `OF-VUE-${String(orderIndex + 1).padStart(4, '0')}`)
    for (let stepIndex = 0; stepIndex < 4; stepIndex += 1) {
      const localIndex = localOrderIndex * 4 + stepIndex
      const operation = operationFixture(
        order.operationIds[stepIndex]!,
        order.orderId,
        `OP-${stepIndex + 1}`,
        H,
        slotIds,
      )
      operations.push(operation)
      const start = 80 * H + Math.floor(localIndex / slotIds.length) * H
      segments.push({
        operationId: operation.id,
        slotId: slotIds[localIndex % slotIds.length]!,
        start,
        end: start + H,
      })
    }
  }
  await engageFixture(pool, world, operations, segments)
  return { world, operations, segments }
}
