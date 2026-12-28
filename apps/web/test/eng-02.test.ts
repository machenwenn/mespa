import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pool, PoolClient } from 'pg'
import { NextRequest } from 'next/server'

import { DEFAULT_OBJECTIVE_LEVELS, DEFAULT_PRIORITY_CRITERIA, initialSchedulingProfile, SimulationAccepted } from '@mespa/contracts'
import type { ContextePlanification } from '@mespa/domain'
import {
  ajouterExceptionCalendrier,
  appliquerSimulation as appliquerSimulationPersistance,
  creerGammePubliee,
  creerOF,
  creerPool,
  creerPoolEffectif,
  creerRessource,
  creerSection,
  creerSite,
  deplacerOperation,
  enTransaction,
  engagerVersionInitiale,
  libererOF,
  poserVerrou,
  publierProfil,
  retirerVerrou,
  saisirAvancementOperation,
} from '@mespa/persistence'

import { traiterProchainJob } from '../../worker/src/jobs.js'
import { POST as creerSimulation } from '../app/api/v1/simulations/route'
import { POST as appliquerSimulationHttp } from '../app/api/v1/simulations/[id]/apply/route'
import { POST as previsualiserSimulation } from '../app/api/v1/simulations/[id]/preview/route'
import { POST as abandonnerSimulationHttp } from '../app/api/v1/simulations/[id]/discard/route'
import { POST as previsualiserRestaurationHttp } from '../app/api/v1/versions/[id]/restore-preview/route'
import { POST as appliquerRestaurationHttp } from '../app/api/v1/versions/[id]/restore/route'
import { avecCsrf, cookieSession } from './session-helper'

vi.mock('../lib/db', () => ({ getPool: () => pool }))

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL || !process.env.MESPA_PYTHON)
const REFERENCE = new Date('2027-01-11T08:00:00Z')
const HORIZON = 8 * 3600

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

beforeEach(async () => {
  if (!URL) return
  await pool.query('TRUNCATE simulation_input CASCADE')
})

afterAll(async () => {
  await pool?.end()
})

interface MondeEng02 {
  siteId: string
  sectionId: string
  profileId: string
  userId: string
  slotId: string
  resourceId: string
  calendarId: string
  orderIds: string[]
  operationIds: string[]
  otherSectionId?: string
  otherSlotId?: string
  poolId?: string
  cookie: string
  cookies: Record<string, string>
}

function headersEng02(monde: MondeEng02, userId = monde.userId): Record<string, string> {
  return avecCsrf(monde.cookies[userId] ?? monde.cookie)
}

async function creerUtilisateur(client: PoolClient, siteId: string, role = 'ordonnanceur'): Promise<string> {
  const user = await client.query<{ id: string }>(
    `INSERT INTO mespa_user (email, display_name, password_hash)
     VALUES ($1, 'Ordonnanceur ENG-02', 'hash-fictif') RETURNING id`,
    [`eng-${crypto.randomUUID()}@example.invalid`],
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

async function creerMondeEng02(options: { swap?: boolean; sharedWorkforce?: boolean } = {}): Promise<MondeEng02> {
  const base = await enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'UTC')
    const sectionId = await creerSection(client, site.id, 'ENG-02', 'Atelier ENG-02')
    const { resourceId, slotId } = await creerRessource(client, sectionId, 'M-ENG-02', 'Slot ENG-02')
    const profile = await client.query<{ id: string }>(
      `INSERT INTO scheduling_profile (
         section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
       ) VALUES ($1, 'PROFIL-ENG-02', 1, $2, $3, 0, 1) RETURNING id`,
      [
        sectionId,
        JSON.stringify(DEFAULT_PRIORITY_CRITERIA),
        JSON.stringify({ levels: DEFAULT_OBJECTIVE_LEVELS.map(level => ({
          ...level,
          weight: options.swap && level.name === 'weightedTardiness' ? 1000 : level.weight,
        })) }),
      ],
    )
    const calendar = await client.query<{ id: string }>(
      'INSERT INTO calendar (site_id, label) VALUES ($1, $2) RETURNING id',
      [site.id, 'Calendrier ENG-02'],
    )
    const calendarId = calendar.rows[0]!.id
    const cycle = await client.query<{ id: string }>(
      'INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, $2) RETURNING id',
      [calendarId, 'Continu ENG-02'],
    )
    await client.query(
      `INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local)
       VALUES ($1, $2, '00:00', '23:59')`,
      [cycle.rows[0]!.id, [1, 2, 3, 4, 5, 6, 7]],
    )
    await client.query(
      `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [calendarId, resourceId, cycle.rows[0]!.id, new Date(REFERENCE.getTime() - 86_400_000), new Date(REFERENCE.getTime() + 86_400_000)],
    )
    const userId = await creerUtilisateur(client, site.id)
    let otherSectionId: string | undefined
    let otherSlotId: string | undefined
    let poolId: string | undefined
    if (options.sharedWorkforce) {
      otherSectionId = await creerSection(client, site.id, 'ENG-02-EXT', 'Section externe ENG-02')
      otherSlotId = (await creerRessource(client, otherSectionId, 'M-ENG-02-EXT', 'Slot externe ENG-02')).slotId
      poolId = await creerPoolEffectif(client, sectionId, 'EQUIPE-PARTAGEE-ENG-02')
      await client.query('INSERT INTO workforce_pool_section (pool_id, section_id) VALUES ($1, $2)', [poolId, otherSectionId])
      await client.query(
        'INSERT INTO staffing_window (pool_id, start_at, end_at, headcount) VALUES ($1, $2, $3, 1)',
        [poolId, new Date(REFERENCE.getTime() - 3_600_000), new Date(REFERENCE.getTime() + 86_400_000)],
      )
    }
    return { siteId: site.id, sectionId, profileId: profile.rows[0]!.id, userId, resourceId, slotId, calendarId, otherSectionId, otherSlotId, poolId }
  })

  const gamme = await creerGammePubliee(pool, {
    siteId: base.siteId,
    articleCode: 'ARTICLE-ENG-02',
    unit: 'piece',
    revisionCode: 'REV-ENG-02',
    revisionVersion: 1,
    routingCode: 'GAMME-ENG-02',
    routingVersion: 1,
    steps: [{
      code: 'OP-ENG-02',
      position: 1,
      quantityReference: 1,
      quantityUnit: 'piece',
      rawTimeSeconds: 3600,
      rawTimeUnit: 'second',
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: false,
      pauseRule: 'AUCUNE',
      slotIds: [base.slotId],
      workforce: base.poolId ? [{ poolId: base.poolId, setup: 0, startup: 0, run: 1 }] : [],
      predecessors: [],
    }],
  })
  const orderIds: string[] = []
  const operationIds: string[] = []
  for (let index = 0; index < 3; index += 1) {
    const order = await creerOF(pool, base.sectionId, {
      quantity: 1,
      unit: 'piece',
      articleRevisionId: gamme.articleRevisionId,
      dueAt: new Date(REFERENCE.getTime() + (options.swap ? (index + 1) * 3_600_000 : (index + 2) * 3_600_000)),
    })
    const release = await libererOF(pool, order.id, {
      routingId: gamme.routingId,
      gammeRevision: 'REV-ENG-02',
      gammeVersion: 1,
      quantite: 1,
      unite: 'piece',
      versionCalcul: '1',
    }, { at: new Date(REFERENCE.getTime() - (3 - index) * 1000) })
    orderIds.push(order.id)
    operationIds.push(release.operationIds[0]!)
  }
  await pool.query(
    'UPDATE work_order SET created_at = $2 WHERE id = $1',
    [orderIds[0], new Date(REFERENCE.getTime() - 3000)],
  )
  await pool.query(
    'UPDATE work_order SET created_at = $2 WHERE id = $1',
    [orderIds[1], new Date(REFERENCE.getTime() - 2000)],
  )
  const cookie = await cookieSession(pool, base.userId)
  return { ...base, orderIds, operationIds, cookie, cookies: { [base.userId]: cookie } }
}

function contexteInitialEng02(monde: MondeEng02): ContextePlanification {
  return {
    origineUtcMs: REFERENCE.getTime(),
    horizonSeconds: HORIZON,
    operations: monde.operationIds.map((operationId, index) => ({
      id: operationId,
      orderId: monde.orderIds[index]!,
      durationSeconds: 3600,
      interruptible: false,
      predecessors: [],
      earliestStartSeconds: 0,
      minDelaySeconds: 0,
      slotIds: [monde.slotId],
      setupSeconds: 0,
      phaseDurations: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
      workforce: monde.poolId ? [{ poolId: monde.poolId, count: 1 }] : [],
      workforcePhases: monde.poolId ? [{ poolId: monde.poolId, setup: 0, startup: 0, run: 1 }] : [],
      pauseRule: 'AUCUNE' as const,
      started: false,
      referenceSegments: [],
      urgent: false,
      createdSeconds: -3000 + index * 1000,
      dueSeconds: (index + 2) * 3600,
    })),
    slots: [{ id: monde.slotId, windows: [{ start: 0, end: HORIZON }] }],
    workforcePools: monde.poolId ? [{ poolId: monde.poolId, start: 0, end: HORIZON, headcount: 1 }] : [],
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
    nowSeconds: 0,
  }
}

async function engagerInitialEng02(monde: MondeEng02): Promise<void> {
  await engagerVersionInitiale(pool, {
    sectionId: monde.sectionId,
    acteurId: monde.userId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Plan initial ENG-02',
    segments: [
      { operationId: monde.operationIds[0]!, slotId: monde.slotId, startAt: new Date(REFERENCE.getTime() + 3_600_000), endAt: new Date(REFERENCE.getTime() + 7_200_000), phases: { setup: 0, startup: 0, run: 3600, unallocated: 0 } },
      { operationId: monde.operationIds[1]!, slotId: monde.slotId, startAt: REFERENCE, endAt: new Date(REFERENCE.getTime() + 3_600_000), phases: { setup: 0, startup: 0, run: 3600, unallocated: 0 } },
      { operationId: monde.operationIds[2]!, slotId: monde.slotId, startAt: new Date(REFERENCE.getTime() + 7_200_000), endAt: new Date(REFERENCE.getTime() + 10_800_000), phases: { setup: 0, startup: 0, run: 3600, unallocated: 0 } },
    ],
    contexte: contexteInitialEng02(monde),
  })
}

async function creerVersion2Eng02(monde: MondeEng02): Promise<string> {
  await deplacerOperation(pool, {
    sectionId: monde.sectionId,
    acteurId: monde.userId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Déplacement ENG-02 avant restauration',
    operationId: monde.operationIds[0]!,
    nouveauDebut: new Date(REFERENCE.getTime() + 4 * 3_600_000),
    versionAttendue: 1,
    contexte: contexteInitialEng02(monde),
  })
  const target = await pool.query<{ id: string }>(
    'SELECT id FROM plan_version WHERE section_id = $1 AND version = 1',
    [monde.sectionId],
  )
  return target.rows[0]!.id
}

async function engagerExterneEng02(monde: MondeEng02, startSeconds: number): Promise<void> {
  if (!monde.otherSectionId || !monde.otherSlotId || !monde.poolId) throw new Error('groupe partagé ENG-02 absent')
  const gamme = await creerGammePubliee(pool, {
    siteId: monde.siteId,
    articleCode: 'ARTICLE-ENG-02-EXT',
    unit: 'piece',
    revisionCode: 'REV-ENG-02-EXT',
    revisionVersion: 1,
    routingCode: 'GAMME-ENG-02-EXT',
    routingVersion: 1,
    steps: [{
      code: 'OP-ENG-02-EXT',
      position: 1,
      quantityReference: 1,
      quantityUnit: 'piece',
      rawTimeSeconds: 3600,
      rawTimeUnit: 'second',
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: false,
      pauseRule: 'AUCUNE',
      slotIds: [monde.otherSlotId],
      workforce: [{ poolId: monde.poolId, setup: 0, startup: 0, run: 1 }],
      predecessors: [],
    }],
  })
  const order = await creerOF(pool, monde.otherSectionId, {
    quantity: 1,
    unit: 'piece',
    articleRevisionId: gamme.articleRevisionId,
  })
  const release = await libererOF(pool, order.id, {
    routingId: gamme.routingId,
    gammeRevision: 'REV-ENG-02-EXT',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: REFERENCE })
  const operationId = release.operationIds[0]!
  await engagerVersionInitiale(pool, {
    sectionId: monde.otherSectionId,
    acteurId: monde.userId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Engagement externe au groupe partagé ENG-02',
    segments: [{
      operationId,
      slotId: monde.otherSlotId,
      startAt: new Date(REFERENCE.getTime() + startSeconds * 1000),
      endAt: new Date(REFERENCE.getTime() + (startSeconds + 3600) * 1000),
      phases: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
    }],
    contexte: {
      origineUtcMs: REFERENCE.getTime(),
      horizonSeconds: HORIZON,
      operations: [{
        id: operationId,
        orderId: order.id,
        durationSeconds: 3600,
        interruptible: false,
        predecessors: [],
        earliestStartSeconds: 0,
        minDelaySeconds: 0,
        slotIds: [monde.otherSlotId],
        setupSeconds: 0,
        phaseDurations: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
        workforce: [{ poolId: monde.poolId, count: 1 }],
        workforcePhases: [{ poolId: monde.poolId, setup: 0, startup: 0, run: 1 }],
        pauseRule: 'AUCUNE',
        started: false,
        referenceSegments: [],
        urgent: false,
        createdSeconds: 0,
      }],
      slots: [{ id: monde.otherSlotId, windows: [{ start: 0, end: HORIZON }] }],
      workforcePools: [{ poolId: monde.poolId, start: 0, end: HORIZON, headcount: 1 }],
      zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
      nowSeconds: 0,
    },
  })
}

function requeteRestorePreviewEng02(versionId: string, monde: MondeEng02, reason: string) {
  return new NextRequest(`http://mespa.invalid/api/v1/versions/${versionId}/restore-preview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headersEng02(monde) },
    body: JSON.stringify({ schemaVersion: 1, reason }),
  })
}

function requeteRestoreApplyEng02(versionId: string, monde: MondeEng02, input: {
  previewToken?: string
  reason: string
  key: string
  ifMatch?: string
  direct?: boolean
}) {
  return new NextRequest(`http://mespa.invalid/api/v1/versions/${versionId}/restore`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headersEng02(monde),
      'idempotency-key': input.key,
      ...(input.ifMatch ? { 'if-match': input.ifMatch } : {}),
    },
    body: JSON.stringify(input.direct ? {
      schemaVersion: 1,
      sectionId: monde.sectionId,
      reason: input.reason,
    } : {
      schemaVersion: 1,
      previewToken: input.previewToken,
      reason: input.reason,
    }),
  })
}

function requeteCreationEng02(monde: MondeEng02, options: { parentSimulationId?: string; workOrderIds?: string[] } = {}) {
  return new NextRequest('http://mespa.invalid/api/v1/simulations', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headersEng02(monde),
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      schemaVersion: 1,
      sectionId: monde.sectionId,
      horizonSeconds: HORIZON,
      profileId: monde.profileId,
      workOrderIds: options.workOrderIds ?? monde.orderIds.slice(0, 2),
      label: 'Simulation ENG-02',
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 5 },
      hypotheses: [],
      ...(options.parentSimulationId ? { parentSimulationId: options.parentSimulationId } : {}),
    }),
  })
}

async function creerResultatEng02(monde: MondeEng02): Promise<string> {
  const creation = await creerSimulation(requeteCreationEng02(monde))
  expect(creation.status).toBe(202)
  const accepted = SimulationAccepted.parse(await creation.json())
  const issue = await traiterProchainJob(pool, 'worker-eng-02', {
    budgetSeconds: 5,
    pythonPath: process.env.MESPA_PYTHON,
    now: () => REFERENCE,
  })
  expect(issue).toEqual({ jobId: accepted.jobId, issue: 'succeeded' })
  return accepted.simulationId
}

function requetePreviewEng02(simulationId: string, monde: MondeEng02, workOrderIds: string[]) {
  return new NextRequest(`http://mespa.invalid/api/v1/simulations/${simulationId}/preview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headersEng02(monde) },
    body: JSON.stringify({ schemaVersion: 1, workOrderIds }),
  })
}

function requeteApplyEng02(simulationId: string, monde: MondeEng02, input: {
  workOrderIds: string[]
  previewToken: string
  key?: string
  ifMatch?: string
  reason?: string
  userId?: string
}) {
  return new NextRequest(`http://mespa.invalid/api/v1/simulations/${simulationId}/apply`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headersEng02(monde, input.userId),
      ...(input.key ? { 'idempotency-key': input.key } : {}),
      ...(input.ifMatch ? { 'if-match': input.ifMatch } : {}),
    },
    body: JSON.stringify({
      schemaVersion: 1,
      workOrderIds: input.workOrderIds,
      previewToken: input.previewToken,
      reason: input.reason ?? 'Engagement ENG-02 confirmé',
    }),
  })
}

async function creerContexteEng02(avecMaintenance = true, swap = false, sharedWorkforce = false): Promise<{ monde: MondeEng02; simulationId: string }> {
  const monde = await creerMondeEng02({ swap, sharedWorkforce })
  await engagerInitialEng02(monde)
  if (avecMaintenance) {
    await pool.query(
      `INSERT INTO calendar_exception (calendar_id, kind, start_at, end_at, label)
       VALUES ($1, 'maintenance', $2, $3, 'Maintenance initiale ENG-02')`,
      [monde.calendarId, REFERENCE, new Date(REFERENCE.getTime() + 7_200_000)],
    )
  }
  const simulationId = await creerResultatEng02(monde)
  return { monde, simulationId }
}

async function compterEffetsEng02(monde: MondeEng02, simulationId: string) {
  const result = await pool.query<{ versions: number; previews: number; consumed: number; events: number; receipts: number; active: number; cycle: string }>(
    `SELECT
       (SELECT count(*)::int FROM plan_version WHERE section_id = $1) AS versions,
       (SELECT count(*)::int FROM simulation_preview WHERE simulation_id = $2) AS previews,
       (SELECT count(*)::int FROM simulation_preview WHERE simulation_id = $2 AND consumed_at IS NOT NULL) AS consumed,
       (SELECT count(*)::int FROM outbox_message WHERE payload->>'simulationId' = $2::text) AS events,
       (SELECT count(*)::int FROM command_receipt WHERE actor_id = $3 AND command = 'simulation.apply') AS receipts,
       (SELECT count(*)::int FROM plan_segment_active WHERE section_id = $1) AS active,
       (SELECT cycle FROM simulation WHERE id = $2) AS cycle`,
    [monde.sectionId, simulationId, monde.userId],
  )
  return result.rows[0]!
}

avecBase('ENG-02 · sélection persistée et préconditions HTTP', () => {
  it('exige les préconditions et expose une prévisualisation complète sans consommer le jeton', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02()
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      expect(preview.status).toBe(200)
      const proposition = await preview.json()
      expect(proposition).toMatchObject({
        workOrderIds: [...selection].sort(),
        expectedVersion: 1,
        modifications: 2,
      })
      expect(Date.parse(proposition.expiresAt)).toBeGreaterThan(REFERENCE.getTime())
      expect(proposition.differences).toHaveLength(2)
      expect(proposition.indicators).toBeDefined()
      expect(proposition.neighborEffects).toBeDefined()

      const sansIfMatch = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
      }), params)
      expect(sansIfMatch.status).toBe(428)
      const sansCle = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        ifMatch: '"plan-1"',
      }), params)
      expect(sansCle.status).toBe(428)
      const versionPerimee = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-0"',
      }), params)
      expect(versionPerimee.status).toBe(412)

      const etat = await pool.query<{ versions: number; consumed: number; events: number; receipts: number }>(
        `SELECT
           (SELECT count(*)::int FROM plan_version WHERE section_id = $1) AS versions,
           (SELECT count(*)::int FROM simulation_preview WHERE simulation_id = $2 AND consumed_at IS NOT NULL) AS consumed,
           (SELECT count(*)::int FROM outbox_message WHERE payload->>'simulationId' = $2::text) AS events,
           (SELECT count(*)::int FROM command_receipt WHERE actor_id = $3 AND command = 'simulation.apply') AS receipts`,
        [monde.sectionId, simulationId, monde.userId],
      )
      expect(etat.rows[0]).toEqual({ versions: 1, consumed: 0, events: 0, receipts: 0 })
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

avecBase('ENG-02 · engagement exact, idempotence et reliquat', () => {
  it('applique une seule fois la sélection affichée et restitue le reçu', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02()
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      expect(preview.status).toBe(200)
      const proposition = await preview.json()
      expect(proposition.modifications).toBe(2)
      const key = crypto.randomUUID()
      const application = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key,
        ifMatch: '"plan-1"',
      }), params)
      expect(application.status).toBe(200)
      expect(await application.json()).toMatchObject({
        planVersion: 2,
        appliedWorkOrderIds: [...selection].sort(),
        remainingWorkOrderIds: [],
        variantRequired: false,
        rejoue: false,
      })
      const replay = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key,
        ifMatch: '"plan-1"',
      }), params)
      expect(replay.status).toBe(200)
      expect((await replay.json()).rejoue).toBe(true)
      const cleDétournée = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key,
        ifMatch: '"plan-1"',
        reason: 'Contenu différent avec la même clé',
      }), params)
      expect(cleDétournée.status).toBe(409)
      const secondeCle = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-1"',
      }), params)
      expect(secondeCle.status).toBe(409)
      expect(await compterEffetsEng02(monde, simulationId)).toEqual({
        versions: 2,
        previews: 1,
        consumed: 1,
        events: 1,
        receipts: 1,
        active: 3,
        cycle: 'APPLIED',
      })
      const conserved = await pool.query<{ start_at: Date }>(
        'SELECT start_at FROM plan_segment_active WHERE section_id = $1 AND operation_id = $2',
        [monde.sectionId, monde.operationIds[2]],
      )
      expect(conserved.rows[0]!.start_at.toISOString()).toBe(new Date(REFERENCE.getTime() + 7_200_000).toISOString())
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('refuse une exclusion implicite et exige une variante explicite pour le reliquat', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02(false)
      const params = { params: Promise.resolve({ id: simulationId }) }
      const first = monde.orderIds[0]!
      const second = monde.orderIds[1]!
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, [first]), params)
      expect(preview.status).toBe(200)
      const proposition = await preview.json()
      expect(proposition.workOrderIds).toEqual([first])
      const application = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: [first],
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-1"',
      }), params)
      expect(application.status).toBe(200)
      expect(await application.json()).toMatchObject({
        planVersion: 2,
        appliedWorkOrderIds: [first],
        remainingWorkOrderIds: [second],
        variantRequired: true,
      })
      const consumedPreview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, [second]), params)
      expect(consumedPreview.status).toBe(409)
      expect((await pool.query('SELECT count(*)::int AS n FROM simulation WHERE section_id = $1', [monde.sectionId])).rows[0]!.n).toBe(1)
      const variant = await creerSimulation(requeteCreationEng02(monde, {
        parentSimulationId: simulationId,
        workOrderIds: [second],
      }))
      expect(variant.status).toBe(202)
      const acceptedVariant = SimulationAccepted.parse(await variant.json())
      expect((await pool.query('SELECT count(*)::int AS n FROM simulation WHERE section_id = $1', [monde.sectionId])).rows[0]!.n).toBe(2)
      const variantIssue = await traiterProchainJob(pool, 'worker-eng-02-variant', {
        budgetSeconds: 5,
        pythonPath: process.env.MESPA_PYTHON,
        now: () => REFERENCE,
      })
      expect(variantIssue).toEqual({ jobId: acceptedVariant.jobId, issue: 'succeeded' })
      const active = await pool.query<{ operation_id: string; start_at: Date }>(
        'SELECT operation_id, start_at FROM plan_segment_active WHERE section_id = $1 ORDER BY operation_id',
        [monde.sectionId],
      )
      expect(active.rows).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

avecBase('ENG-02 · fraîcheur, expiration et acteur', () => {
  it('refuse une maintenance apparue sans changer le numéro du plan', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02()
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      expect(preview.status).toBe(200)
      const proposition = await preview.json()
      await pool.query(
        `INSERT INTO calendar_exception (calendar_id, kind, start_at, end_at, label)
         VALUES ($1, 'maintenance', $2, $3, 'Maintenance apparue après preview ENG-02')`,
        [monde.calendarId, REFERENCE, new Date(REFERENCE.getTime() + HORIZON * 1000)],
      )
      const application = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-1"',
      }), params)
      expect(application.status).toBe(409)
      expect(await application.json()).toMatchObject({ code: 'REVISION_STALE', recoveryAction: 'recalculate' })
      expect(await compterEffetsEng02(monde, simulationId)).toEqual({
        versions: 1,
        previews: 1,
        consumed: 0,
        events: 0,
        receipts: 0,
        active: 3,
        cycle: 'DRAFT',
      })
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('lie le jeton à son acteur et refuse son expiration sans effet', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02(false)
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      expect(preview.status).toBe(200)
      const proposition = await preview.json()
      const otherUser = await enTransaction(pool, client => creerUtilisateur(client, monde.siteId))
      monde.cookies[otherUser] = await cookieSession(pool, otherUser)
      const otherActor = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-1"',
        userId: otherUser,
      }), params)
      expect(otherActor.status).toBe(403)
      vi.setSystemTime(new Date(REFERENCE.getTime() + 301_000))
      const expired = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-1"',
      }), params)
      expect(expired.status).toBe(409)
      expect(await expired.json()).toMatchObject({ code: 'PREVIEW_EXPIRED', recoveryAction: 'preview' })
      expect(await compterEffetsEng02(monde, simulationId)).toMatchObject({
        versions: 1,
        consumed: 0,
        events: 0,
        receipts: 0,
        cycle: 'DRAFT',
      })
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

avecBase('ENG-02 · deux connexions concurrentes', () => {
  it('restitue le même reçu à deux validations simultanées avec une même clé', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02(false)
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      const proposition = await preview.json()
      const key = crypto.randomUUID()
      let release!: () => void
      const barrier = new Promise<void>(resolve => { release = resolve })
      const calls = [
        () => appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
          workOrderIds: selection, previewToken: proposition.previewToken, key, ifMatch: '"plan-1"',
        }), params),
        () => appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
          workOrderIds: selection, previewToken: proposition.previewToken, key, ifMatch: '"plan-1"',
        }), params),
      ]
      const pending = Promise.all(calls.map(call => barrier.then(call)))
      release()
      const responses = await pending
      expect(responses.map(response => response.status)).toEqual([200, 200])
      const bodies = await Promise.all(responses.map(response => response.json()))
      expect(bodies.map(body => body.rejoue).sort()).toEqual([false, true])
      expect(await compterEffetsEng02(monde, simulationId)).toMatchObject({
        versions: 2,
        consumed: 1,
        events: 1,
        receipts: 1,
        cycle: 'APPLIED',
      })
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('autorise un seul effet avec deux clés différentes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02(false)
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      const proposition = await preview.json()
      let release!: () => void
      const barrier = new Promise<void>(resolve => { release = resolve })
      const calls = [crypto.randomUUID(), crypto.randomUUID()].map(key => () =>
        appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
          workOrderIds: selection, previewToken: proposition.previewToken, key, ifMatch: '"plan-1"',
        }), params),
      )
      const pending = Promise.all(calls.map(call => barrier.then(call)))
      release()
      const responses = await pending
      expect(responses.map(response => response.status).sort()).toEqual([200, 409])
      expect(await compterEffetsEng02(monde, simulationId)).toMatchObject({
        versions: 2,
        consumed: 1,
        events: 1,
        receipts: 1,
        cycle: 'APPLIED',
      })
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

avecBase('ENG-02 · restauration prévisualisée', () => {
  it('refuse la commande directe puis crée une nouvelle version idempotente', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const monde = await creerMondeEng02()
      await engagerInitialEng02(monde)
      const targetVersionId = await creerVersion2Eng02(monde)
      const params = { params: Promise.resolve({ id: targetVersionId }) }
      const reason = 'Restauration ENG-02 validée par l’ordonnanceur'
      const preview = await previsualiserRestaurationHttp(requeteRestorePreviewEng02(targetVersionId, monde, reason), params)
      expect(preview.status).toBe(202)
      const proposition = await preview.json()
      expect(proposition).toMatchObject({ targetVersion: 1, expectedVersion: 2, modifications: 1 })
      expect(proposition.differences[0].operationId).toBe(monde.operationIds[0])
      const direct = await appliquerRestaurationHttp(requeteRestoreApplyEng02(targetVersionId, monde, {
        reason,
        key: crypto.randomUUID(),
        ifMatch: '"plan-2"',
        direct: true,
      }), params)
      expect(direct.status).toBe(428)
      expect(direct.headers.get('deprecation')).toBe('true')
      expect((await pool.query('SELECT count(*)::int AS n FROM plan_version WHERE section_id = $1', [monde.sectionId])).rows[0]!.n).toBe(2)
      const key = crypto.randomUUID()
      const application = await appliquerRestaurationHttp(requeteRestoreApplyEng02(targetVersionId, monde, {
        previewToken: proposition.previewToken,
        reason,
        key,
        ifMatch: '"plan-2"',
      }), params)
      expect(application.status).toBe(200)
      expect(await application.json()).toMatchObject({ planVersion: 3, restoredFromVersion: 1, rejoue: false })
      const replay = await appliquerRestaurationHttp(requeteRestoreApplyEng02(targetVersionId, monde, {
        previewToken: proposition.previewToken,
        reason,
        key,
        ifMatch: '"plan-2"',
      }), params)
      expect(replay.status).toBe(200)
      expect((await replay.json()).rejoue).toBe(true)
      const etat = await pool.query<{ versions: number; consumed: number; events: number; receipts: number }>(
        `SELECT
           (SELECT count(*)::int FROM plan_version WHERE section_id = $1) AS versions,
           (SELECT count(*)::int FROM plan_restore_preview WHERE target_version_id = $2 AND consumed_at IS NOT NULL) AS consumed,
           (SELECT count(*)::int FROM outbox_message WHERE section_id = $1 AND payload->>'source' = 'restore') AS events,
           (SELECT count(*)::int FROM command_receipt WHERE actor_id = $3 AND command = 'plan.restore') AS receipts`,
        [monde.sectionId, targetVersionId, monde.userId],
      )
      expect(etat.rows[0]).toEqual({ versions: 3, consumed: 1, events: 1, receipts: 1 })
      const restored = await pool.query<{ start_at: Date }>(
        'SELECT start_at FROM plan_segment_active WHERE section_id = $1 AND operation_id = $2',
        [monde.sectionId, monde.operationIds[0]],
      )
      expect(restored.rows[0]!.start_at.toISOString()).toBe(new Date(REFERENCE.getTime() + 3_600_000).toISOString())
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('refuse une restauration dont les contraintes ont changé après preview', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const monde = await creerMondeEng02()
      await engagerInitialEng02(monde)
      const targetVersionId = await creerVersion2Eng02(monde)
      const params = { params: Promise.resolve({ id: targetVersionId }) }
      const reason = 'Restauration ENG-02 devenue périmée'
      const preview = await previsualiserRestaurationHttp(requeteRestorePreviewEng02(targetVersionId, monde, reason), params)
      expect(preview.status).toBe(202)
      const proposition = await preview.json()
      await pool.query(
        `INSERT INTO calendar_exception (calendar_id, kind, start_at, end_at, label)
         VALUES ($1, 'maintenance', $2, $3, 'Maintenance de restauration ENG-02')`,
        [monde.calendarId, REFERENCE, new Date(REFERENCE.getTime() + HORIZON * 1000)],
      )
      const application = await appliquerRestaurationHttp(requeteRestoreApplyEng02(targetVersionId, monde, {
        previewToken: proposition.previewToken,
        reason,
        key: crypto.randomUUID(),
        ifMatch: '"plan-2"',
      }), params)
      expect(application.status).toBe(409)
      expect(await application.json()).toMatchObject({ code: 'REVISION_STALE', recoveryAction: 'restore-preview' })
      const etat = await pool.query<{ versions: number; consumed: number; events: number; receipts: number }>(
        `SELECT
           (SELECT count(*)::int FROM plan_version WHERE section_id = $1) AS versions,
           (SELECT count(*)::int FROM plan_restore_preview WHERE target_version_id = $2 AND consumed_at IS NOT NULL) AS consumed,
           (SELECT count(*)::int FROM outbox_message WHERE section_id = $1 AND payload->>'source' = 'restore') AS events,
           (SELECT count(*)::int FROM command_receipt WHERE actor_id = $3 AND command = 'plan.restore') AS receipts`,
        [monde.sectionId, targetVersionId, monde.userId],
      )
      expect(etat.rows[0]).toEqual({ versions: 2, consumed: 0, events: 0, receipts: 0 })
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('refuse une restauration qui écraserait un avancement réalisé sans modifier son historique', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const monde = await creerMondeEng02()
      await engagerInitialEng02(monde)
      const targetVersionId = await creerVersion2Eng02(monde)
      const params = { params: Promise.resolve({ id: targetVersionId }) }
      const reason = 'Restauration ENG-02 avec avancement réel'
      const preview = await previsualiserRestaurationHttp(requeteRestorePreviewEng02(targetVersionId, monde, reason), params)
      expect(preview.status).toBe(202)
      const proposition = await preview.json()
      await saisirAvancementOperation(pool, monde.operationIds[0]!, {
        quantityConforme: 0,
        resteAFaire: 1800,
        at: new Date(REFERENCE.getTime() + 1000),
        motive: 'Avancement réel ENG-02 à préserver',
        completedPhases: [],
        occupied: true,
        occupancyCertain: true,
        workStartedAt: new Date(REFERENCE.getTime() + 4 * 3_600_000),
      })
      const application = await appliquerRestaurationHttp(requeteRestoreApplyEng02(targetVersionId, monde, {
        previewToken: proposition.previewToken,
        reason,
        key: crypto.randomUUID(),
        ifMatch: '"plan-2"',
      }), params)
      expect(application.status).toBe(409)
      expect(await application.json()).toMatchObject({ code: 'REVISION_STALE', recoveryAction: 'restore-preview' })
      const etat = await pool.query<{ versions: number; consumed: number; events: number; progress: number; remaining: number | null }>(
        `SELECT
           (SELECT count(*)::int FROM plan_version WHERE section_id = $1) AS versions,
           (SELECT count(*)::int FROM plan_restore_preview WHERE target_version_id = $2 AND consumed_at IS NOT NULL) AS consumed,
           (SELECT count(*)::int FROM outbox_message WHERE section_id = $1 AND payload->>'source' = 'restore') AS events,
           (SELECT count(*)::int FROM work_order_progress WHERE operation_id = $3) AS progress,
           (SELECT remaining_seconds FROM work_order_operation_state WHERE operation_id = $3) AS remaining`,
        [monde.sectionId, targetVersionId, monde.operationIds[0]],
      )
      expect(etat.rows[0]).toEqual({ versions: 2, consumed: 0, events: 0, progress: 1, remaining: 1800 })
      const active = await pool.query<{ start_at: Date }>(
        'SELECT start_at FROM plan_segment_active WHERE section_id = $1 AND operation_id = $2',
        [monde.sectionId, monde.operationIds[0]],
      )
      expect(active.rows[0]!.start_at.toISOString()).toBe(new Date(REFERENCE.getTime() + 4 * 3_600_000).toISOString())
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

avecBase('ENG-02 · dépendance entre OF sélectionnés', () => {
  it('refuse A seul et B seul, accepte A+B et conserve tous les segments de C', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02(false, true)
      const params = { params: Promise.resolve({ id: simulationId }) }
      const [orderB, orderA, orderC] = monde.orderIds
      for (const selection of [[orderA!], [orderB!]]) {
        const refused = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
        expect(refused.status).toBe(409)
        const problem = await refused.json()
        expect(problem.violations.some((violation: { code: string }) => violation.code === 'RESOURCE_CAPACITY')).toBe(true)
      }
      expect((await pool.query('SELECT count(*)::int AS n FROM simulation_preview WHERE simulation_id = $1', [simulationId])).rows[0]!.n).toBe(0)
      const accepted = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, [orderA!, orderB!]), params)
      expect(accepted.status).toBe(200)
      const proposition = await accepted.json()
      expect(proposition.modifications).toBe(2)
      const segmentA = proposition.segments.find((segment: { operationId: string }) => segment.operationId === monde.operationIds[1])
      const segmentB = proposition.segments.find((segment: { operationId: string }) => segment.operationId === monde.operationIds[0])
      const segmentC = proposition.segments.find((segment: { operationId: string }) => segment.operationId === monde.operationIds[2])
      expect(segmentA).toMatchObject({
        startAt: new Date(REFERENCE.getTime() + 3_600_000).toISOString(),
        endAt: new Date(REFERENCE.getTime() + 7_200_000).toISOString(),
      })
      expect(segmentB).toMatchObject({
        startAt: REFERENCE.toISOString(),
        endAt: new Date(REFERENCE.getTime() + 3_600_000).toISOString(),
      })
      expect(segmentC).toMatchObject({
        startAt: new Date(REFERENCE.getTime() + 7_200_000).toISOString(),
        endAt: new Date(REFERENCE.getTime() + 10_800_000).toISOString(),
      })
      expect(proposition.workOrderIds).not.toContain(orderC)
      const application = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: [orderA!, orderB!],
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-1"',
      }), params)
      expect(application.status).toBe(200)
      expect(await application.json()).toMatchObject({ planVersion: 2, variantRequired: false, remainingWorkOrderIds: [] })
      const activeC = await pool.query<{ start_at: Date; end_at: Date }>(
        'SELECT start_at, end_at FROM plan_segment_active WHERE section_id = $1 AND operation_id = $2',
        [monde.sectionId, monde.operationIds[2]],
      )
      expect(activeC.rows[0]!.start_at.toISOString()).toBe(new Date(REFERENCE.getTime() + 7_200_000).toISOString())
      expect(activeC.rows[0]!.end_at.toISOString()).toBe(new Date(REFERENCE.getTime() + 10_800_000).toISOString())
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

avecBase('ENG-02 · atomicité et abandon', () => {
  it('annule segments, version, jeton, reçu et événement si une panne suit leur écriture', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    const functionName = `fail_eng02_${crypto.randomUUID().replaceAll('-', '')}`
    try {
      const { monde, simulationId } = await creerContexteEng02()
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      const proposition = await preview.json()
      await pool.query(
        `CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           IF NEW.payload->>'simulationId' = '${simulationId}' THEN
             RAISE EXCEPTION 'panne ENG-02 après segments';
           END IF;
           RETURN NEW;
         END;
         $$`,
      )
      await pool.query(
        `CREATE TRIGGER ${functionName} BEFORE INSERT ON outbox_message
         FOR EACH ROW EXECUTE FUNCTION ${functionName}()`,
      )
      const application = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-1"',
      }), params)
      expect(application.status).toBe(500)
      expect(await compterEffetsEng02(monde, simulationId)).toEqual({
        versions: 1,
        previews: 1,
        consumed: 0,
        events: 0,
        receipts: 0,
        active: 3,
        cycle: 'DRAFT',
      })
      const active = await pool.query<{ operation_id: string; start_at: Date }>(
        'SELECT operation_id, start_at FROM plan_segment_active WHERE section_id = $1 ORDER BY start_at',
        [monde.sectionId],
      )
      expect(active.rows.map(row => row.start_at.toISOString())).toEqual([
        REFERENCE.toISOString(),
        new Date(REFERENCE.getTime() + 3_600_000).toISOString(),
        new Date(REFERENCE.getTime() + 7_200_000).toISOString(),
      ])
      const refusal = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_event
         WHERE action = 'simulation.applied' AND entity_id = $1 AND result = 'error'`,
        [simulationId],
      )
      expect(refusal.rows[0]!.n).toBe(1)
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS ${functionName} ON outbox_message`)
      await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`)
      vi.useRealTimers()
    }
  }, 30_000)

  it('invalide les jetons et audite un abandon sans effet de planning', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02(false)
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      const proposition = await preview.json()
      const discarded = await abandonnerSimulationHttp(new NextRequest(`http://mespa.invalid/api/v1/simulations/${simulationId}/discard`, {
        method: 'POST',
        headers: headersEng02(monde),
      }), params)
      expect(discarded.status).toBe(200)
      expect(await discarded.json()).toMatchObject({ cycle: 'DISCARDED' })
      const token = await pool.query<{ consumed_at: Date | null; invalidated_at: Date | null }>(
        'SELECT consumed_at, invalidated_at FROM simulation_preview WHERE token = $1',
        [proposition.previewToken],
      )
      expect(token.rows[0]!.consumed_at).toBeNull()
      expect(token.rows[0]!.invalidated_at).not.toBeNull()
      const application = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-1"',
      }), params)
      expect(application.status).toBe(409)
      expect(await compterEffetsEng02(monde, simulationId)).toMatchObject({
        versions: 1,
        consumed: 0,
        events: 0,
        receipts: 0,
        cycle: 'DISCARDED',
      })
      const audit = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_event
         WHERE action = 'simulation.discarded' AND entity_id = $1 AND result = 'ok'`,
        [simulationId],
      )
      expect(audit.rows[0]!.n).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

avecBase('ENG-02 · revisions vivantes et droits courants', () => {
  for (const scenario of ['profile', 'lock', 'progress', 'frozen', 'rights'] as const) {
    it(`refuse sans mutation après changement ${scenario}`, async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(REFERENCE)
      try {
        const { monde, simulationId } = await creerContexteEng02(false)
        const params = { params: Promise.resolve({ id: simulationId }) }
        const selection = monde.orderIds.slice(0, 2)
        const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
        expect(preview.status).toBe(200)
        const proposition = await preview.json()
        if (scenario === 'profile' || scenario === 'frozen') {
          const profile = initialSchedulingProfile('PROFIL-ENG-02')
          profile.zones = scenario === 'frozen'
            ? { frozenUntilSeconds: HORIZON, limitedUntilSeconds: HORIZON + 1 }
            : { frozenUntilSeconds: 0, limitedUntilSeconds: 1 }
          const publisher = await enTransaction(pool, client => creerUtilisateur(client, monde.siteId, 'admin'))
          await publierProfil(pool, {
            sectionId: monde.sectionId,
            acteurId: publisher,
            correlationId: crypto.randomUUID(),
            cleIdempotence: crypto.randomUUID(),
            baseProfileId: monde.profileId,
            reason: 'Révision ENG-02 après prévisualisation',
            profile,
            referenceDate: new Date(REFERENCE.getTime() + 1000),
          })
        } else if (scenario === 'lock') {
          await poserVerrou(pool, {
            sectionId: monde.sectionId,
            operationId: monde.operationIds[2]!,
            versionAttendue: 1,
            motif: 'Verrou ENG-02 après prévisualisation',
            acteurId: monde.userId,
            correlationId: crypto.randomUUID(),
            cleIdempotence: crypto.randomUUID(),
            contexte: contexteInitialEng02(monde),
          })
        } else if (scenario === 'progress') {
          await saisirAvancementOperation(pool, monde.operationIds[2]!, {
            quantityConforme: 0,
            resteAFaire: 1800,
            at: new Date(REFERENCE.getTime() + 1000),
            motive: 'Avancement ENG-02',
            completedPhases: [],
            occupied: false,
            occupancyCertain: true,
          })
        } else {
          await pool.query('DELETE FROM user_role WHERE user_id = $1', [monde.userId])
        }
        const application = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
          workOrderIds: selection,
          previewToken: proposition.previewToken,
          key: crypto.randomUUID(),
          ifMatch: '"plan-1"',
        }), params)
        expect(application.status).toBe(scenario === 'rights' ? 403 : 409)
        if (scenario !== 'rights') expect(await application.json()).toMatchObject({ code: 'REVISION_STALE' })
        expect(await compterEffetsEng02(monde, simulationId)).toMatchObject({
          versions: 1,
          consumed: 0,
          events: 0,
          receipts: 0,
          cycle: 'DRAFT',
        })
      } finally {
        vi.useRealTimers()
      }
    }, 30_000)
  }
})

avecBase('ENG-02 · retrait de verrou et protocole commun', () => {
  it('prend le verrou de section avant le verrou manuel', async () => {
    const monde = await creerMondeEng02()
    await engagerInitialEng02(monde)
    const pose = await poserVerrou(pool, {
      sectionId: monde.sectionId,
      operationId: monde.operationIds[2]!,
      versionAttendue: 1,
      motif: 'Verrou ENG-02 à retirer',
      acteurId: monde.userId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      contexte: contexteInitialEng02(monde),
    })
    const queries: string[] = []
    const connect = pool.connect.bind(pool)
    const connectSpy = vi.spyOn(pool, 'connect').mockImplementation(async () => {
      const client = await connect()
      client.query = new Proxy(client.query, {
        apply(target, thisArg, args) {
          queries.push(String(args[0]))
          return Reflect.apply(target, thisArg, args)
        },
      })
      return client
    })
    try {
      await retirerVerrou(pool, {
        verrouId: pose.lockId,
        acteurId: monde.userId,
        correlationId: crypto.randomUUID(),
        cleIdempotence: crypto.randomUUID(),
        motif: 'Retrait ENG-02 sous protocole commun',
      })
    } finally {
      connectSpy.mockRestore()
    }
    const sectionLock = queries.findIndex(query =>
      query.includes('FROM section WHERE id = ANY') && query.includes('FOR UPDATE'))
    const manualLock = queries.findIndex(query =>
      query.includes('FROM manual_lock l JOIN plan_version v') && query.includes('FOR UPDATE OF l'))
    expect(sectionLock).toBeGreaterThanOrEqual(0)
    expect(manualLock).toBeGreaterThan(sectionLock)
    expect((await pool.query('SELECT removed_at FROM manual_lock WHERE id = $1', [pose.lockId])).rows[0]!.removed_at).not.toBeNull()
  })
})

avecBase('ENG-02 · groupe humain partagé entre sections', () => {
  it('revalide les engagements externes sans changer la version locale', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02(true, false, true)
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      expect(preview.status).toBe(200)
      const proposition = await preview.json()
      const externalStart = REFERENCE.getTime() + 3 * 3_600_000
      const externalEnd = externalStart + 3_600_000
      const selectedOperations = new Set(monde.operationIds.slice(0, 2))
      const sharedConflicts = proposition.segments.filter((segment: { operationId: string; startAt: string; endAt: string }) =>
        selectedOperations.has(segment.operationId) &&
        Date.parse(segment.startAt) < externalEnd && Date.parse(segment.endAt) > externalStart)
      expect(sharedConflicts.length).toBeGreaterThan(0)
      await engagerExterneEng02(monde, 3 * 3600)
      const application = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-1"',
      }), params)
      expect(application.status).toBe(409)
      expect(await application.json()).toMatchObject({ code: 'REVISION_STALE' })
      expect(await compterEffetsEng02(monde, simulationId)).toMatchObject({
        versions: 1,
        consumed: 0,
        events: 0,
        receipts: 0,
        active: 3,
        cycle: 'DRAFT',
      })
      expect((await pool.query('SELECT count(*)::int AS n FROM plan_version WHERE section_id = $1', [monde.otherSectionId])).rows[0]!.n).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

avecBase('ENG-02 · refus des résultats non engageables', () => {
  it('refuse absence de résultat, OF hors sélection, preuve altérée et segments navigateur', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const monde = await creerMondeEng02()
      await engagerInitialEng02(monde)
      const creation = await creerSimulation(requeteCreationEng02(monde))
      expect(creation.status).toBe(202)
      const accepted = SimulationAccepted.parse(await creation.json())
      const simulationId = accepted.simulationId
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const missing = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      expect(missing.status).toBe(409)
      expect(await compterEffetsEng02(monde, simulationId)).toMatchObject({
        versions: 1,
        previews: 0,
        consumed: 0,
        events: 0,
        receipts: 0,
        cycle: 'DRAFT',
      })
      const issue = await traiterProchainJob(pool, 'worker-eng-02-refus', {
        budgetSeconds: 5,
        pythonPath: process.env.MESPA_PYTHON,
        now: () => REFERENCE,
      })
      expect(issue).toEqual({ jobId: accepted.jobId, issue: 'succeeded' })
      const outside = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, [monde.orderIds[2]!]), params)
      expect(outside.status).toBe(409)
      expect((await outside.json()).exclusions).toHaveLength(1)
      await pool.query(
        `UPDATE simulation_result SET payload = jsonb_set(payload, '{verificationScope}', '"supported-constraints"', false)
         WHERE simulation_id = $1`,
        [simulationId],
      )
      const unverified = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      expect(unverified.status).toBe(409)
      const clientSegments = await previsualiserSimulation(new NextRequest(`http://mespa.invalid/api/v1/simulations/${simulationId}/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headersEng02(monde) },
        body: JSON.stringify({ schemaVersion: 1, workOrderIds: selection, segmentsProposes: [] }),
      }), params)
      expect(clientSegments.status).toBe(422)
      expect(await compterEffetsEng02(monde, simulationId)).toMatchObject({
        versions: 1,
        previews: 0,
        consumed: 0,
        events: 0,
        receipts: 0,
        active: 3,
        cycle: 'DRAFT',
      })
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

avecBase('ENG-02 · compatibilité des anciens jetons', () => {
  it('relit un jeton antérieur en lecture seule et refuse son application sans mutation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    try {
      const { monde, simulationId } = await creerContexteEng02(false)
      const selection = monde.orderIds.slice(0, 2)
      const base = await pool.query<{ plan_version_id: string; fingerprint: string }>(
        `SELECT pv.id AS plan_version_id, si.fingerprint
         FROM simulation s
         JOIN simulation_input si ON si.id = s.input_id
         JOIN plan_version pv ON pv.section_id = s.section_id AND pv.version = 1
         WHERE s.id = $1`,
        [simulationId],
      )
      const legacyToken = crypto.randomUUID()
      await pool.query(
        `INSERT INTO simulation_preview (
           simulation_id, token, work_order_ids, plan_version_id, plan_version_number, input_fingerprint, summary
         ) VALUES ($1, $2, $3, $4, 1, $5, '{}')`,
        [simulationId, legacyToken, JSON.stringify([...selection].sort()), base.rows[0]!.plan_version_id, base.rows[0]!.fingerprint],
      )
      const legacy = await pool.query<{
        actor_id: string | null
        result_id: string | null
        expires_at: Date | null
        summary_fingerprint: string | null
      }>(
        `SELECT actor_id, result_id, expires_at, summary_fingerprint
         FROM simulation_preview WHERE token = $1`,
        [legacyToken],
      )
      expect(legacy.rows[0]).toEqual({ actor_id: null, result_id: null, expires_at: null, summary_fingerprint: null })
      const params = { params: Promise.resolve({ id: simulationId }) }
      const application = await appliquerSimulationHttp(requeteApplyEng02(simulationId, monde, {
        workOrderIds: selection,
        previewToken: legacyToken,
        key: crypto.randomUUID(),
        ifMatch: '"plan-1"',
      }), params)
      expect(application.status).toBe(409)
      expect(await application.json()).toMatchObject({ code: 'REVISION_STALE', recoveryAction: 'preview' })
      expect(await compterEffetsEng02(monde, simulationId)).toEqual({
        versions: 1,
        previews: 1,
        consumed: 0,
        events: 0,
        receipts: 0,
        active: 3,
        cycle: 'DRAFT',
      })
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

avecBase('ENG-02 · barrière maintenance puis application', () => {
  it('impose la relecture de la maintenance commise sur une seconde connexion', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(REFERENCE)
    const client = await pool.connect()
    try {
      const { monde, simulationId } = await creerContexteEng02()
      const params = { params: Promise.resolve({ id: simulationId }) }
      const selection = monde.orderIds.slice(0, 2)
      const preview = await previsualiserSimulation(requetePreviewEng02(simulationId, monde, selection), params)
      expect(preview.status).toBe(200)
      const proposition = await preview.json()
      await client.query('BEGIN')
      await client.query('SELECT id FROM section WHERE id = $1 FOR UPDATE', [monde.sectionId])
      let markEntered!: () => void
      const entered = new Promise<void>(resolve => { markEntered = resolve })
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      const application = appliquerSimulationPersistance(pool, {
        simulationId,
        acteurId: monde.userId,
        correlationId: crypto.randomUUID(),
        cleIdempotence: crypto.randomUUID(),
        workOrderIds: selection,
        previewToken: proposition.previewToken,
        motif: 'Application concurrente ENG-02',
        versionAttendue: 1,
      }, {
        now: () => REFERENCE,
        barriers: {
          beforePerimeterLock: async () => {
            markEntered()
            await gate
          },
        },
      })
      await entered
      await ajouterExceptionCalendrier(client, monde.calendarId, {
        kind: 'maintenance',
        startAt: new Date(REFERENCE.getTime() + 3 * 3_600_000),
        endAt: new Date(REFERENCE.getTime() + 4 * 3_600_000),
        label: 'Maintenance concurrente ENG-02',
      })
      await client.query('COMMIT')
      release()
      await expect(application).rejects.toMatchObject({ code: 'REVISION_STALE' })
      expect(await compterEffetsEng02(monde, simulationId)).toMatchObject({
        versions: 1,
        consumed: 0,
        events: 0,
        receipts: 0,
        active: 3,
        cycle: 'DRAFT',
      })
      expect((await pool.query('SELECT count(*)::int AS n FROM calendar_exception WHERE calendar_id = $1 AND label = $2', [monde.calendarId, 'Maintenance concurrente ENG-02'])).rows[0]!.n).toBe(1)
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      client.release()
      vi.useRealTimers()
    }
  }, 30_000)
})
