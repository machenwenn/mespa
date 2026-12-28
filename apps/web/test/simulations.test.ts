import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Pool } from 'pg'
import { NextRequest } from 'next/server'

import { DEFAULT_OBJECTIVE_LEVELS, DEFAULT_PRIORITY_CRITERIA, initialSchedulingProfile, ProfilePreviewResponse, ProfileListResponse, PublishProfileResponse, SimulationAccepted, validerSimulationInputCourante } from '@mespa/contracts'
import type { ContextePlanification } from '@mespa/domain'
import {
  creerGammePubliee,
  creerOF,
  creerPool,
  creerRessource,
  creerSection,
  creerSite,
  enTransaction,
  engagerVersionInitiale,
  libererOF,
  lireEntreeSimulation,
} from '@mespa/persistence'

import { traiterProchainJob } from '../../worker/src/jobs.js'
import { POST as creerSimulation } from '../app/api/v1/simulations/route'
import { GET as lireSimulationHttp } from '../app/api/v1/simulations/[id]/route'
import { POST as appliquerSimulationHttp } from '../app/api/v1/simulations/[id]/apply/route'
import { POST as previsualiserSimulation } from '../app/api/v1/simulations/[id]/preview/route'
import { GET as listerProfilsHttp, POST as publierProfilHttp } from '../app/api/v1/sections/[id]/profiles/route'
import { POST as apercevoirProfilHttp } from '../app/api/v1/sections/[id]/profiles/preview/route'
import { headersSession } from './session-helper'

vi.mock('../lib/db', () => ({ getPool: () => pool }))

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

afterAll(async () => {
  await pool?.end()
})

avecBase('SNP-02 · autorité serveur de la création de simulation', () => {
  it('refuse un payload client sans créer de simulation, de job ou de reçu', async () => {
    const { sectionId, userId } = await enTransaction(pool, async client => {
      const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`)
      const sectionId = await creerSection(client, site.id, 'SNP-02-PAYLOAD', 'Atelier SNP-02')
      const user = await client.query<{ id: string }>(
        `INSERT INTO mespa_user (email, display_name, password_hash)
         VALUES ($1, 'Ordonnanceur SNP-02', 'hash-fictif') RETURNING id`,
        [`snp-${crypto.randomUUID()}@example.invalid`],
      )
      const userId = user.rows[0]!.id
      const scope = await client.query<{ id: string }>(
        `INSERT INTO scope (kind, ref_id) VALUES ('site', $1)
         ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
        [site.id],
      )
      await client.query(
        'INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, $2, $3)',
        [userId, 'ordonnanceur', scope.rows[0]!.id],
      )
      return { sectionId, userId }
    })
    const avant = await pool.query<{ n: number }>(
      `SELECT
         (SELECT count(*)::int FROM simulation WHERE section_id = $1) AS simulations,
         (SELECT count(*)::int FROM job j JOIN simulation s ON s.id = j.simulation_id WHERE s.section_id = $1) AS jobs,
         (SELECT count(*)::int FROM command_receipt WHERE actor_id = $2) AS receipts`,
      [sectionId, userId],
    )

    const response = await creerSimulation(new NextRequest('http://mespa.invalid/api/v1/simulations', {
      method: 'POST',
      headers: await headersSession(pool, userId, {
        'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID(),
      }),
      body: JSON.stringify({
        schemaVersion: 1,
        sectionId,
        parameters: { seed: 42, threads: 1, timeBudgetSeconds: 30 },
        payload: {
          operations: [{ id: crypto.randomUUID(), durationSeconds: 3600 }],
        },
      }),
    }))

    expect(response.status).toBe(422)
    const apres = await pool.query<{ simulations: number; jobs: number; receipts: number }>(
      `SELECT
         (SELECT count(*)::int FROM simulation WHERE section_id = $1) AS simulations,
         (SELECT count(*)::int FROM job j JOIN simulation s ON s.id = j.simulation_id WHERE s.section_id = $1) AS jobs,
         (SELECT count(*)::int FROM command_receipt WHERE actor_id = $2) AS receipts`,
      [sectionId, userId],
    )
    expect(apres.rows[0]).toEqual(avant.rows[0])
  })
})

interface MondeHttp {
  sectionId: string
  profileId: string
  userId: string
  orderId: string
  operationId: string
  slotId: string
  articleRevisionId: string
  routingId: string
  reference: Date
}

async function creerMondeHttp(): Promise<MondeHttp> {
  const reference = new Date()
  const base = await enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
    const sectionId = await creerSection(client, site.id, 'SNP-HTTP', 'Atelier HTTP SNP-02')
    const { resourceId, slotId } = await creerRessource(client, sectionId, 'M-HTTP', 'Slot HTTP')
    const profile = await client.query<{ id: string }>(
      `INSERT INTO scheduling_profile (
         section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
       ) VALUES ($1, 'PROFIL-HTTP', 1, $2, $3, 0, 1) RETURNING id`,
      [sectionId, JSON.stringify(DEFAULT_PRIORITY_CRITERIA), JSON.stringify({ levels: DEFAULT_OBJECTIVE_LEVELS })],
    )
    const calendar = await client.query<{ id: string }>(
      'INSERT INTO calendar (site_id, label) VALUES ($1, $2) RETURNING id',
      [site.id, 'Calendrier HTTP'],
    )
    const cycle = await client.query<{ id: string }>(
      'INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, $2) RETURNING id',
      [calendar.rows[0]!.id, 'Continu'],
    )
    await client.query(
      `INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local)
       VALUES ($1, $2, '00:00', '23:59')`,
      [cycle.rows[0]!.id, [1, 2, 3, 4, 5, 6, 7]],
    )
    await client.query(
      `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [calendar.rows[0]!.id, resourceId, cycle.rows[0]!.id, new Date(reference.getTime() - 86_400_000), new Date(reference.getTime() + 30 * 86_400_000)],
    )
    const user = await client.query<{ id: string }>(
      `INSERT INTO mespa_user (email, display_name, password_hash)
       VALUES ($1, 'Ordonnanceur HTTP', 'hash-fictif') RETURNING id`,
      [`http-${crypto.randomUUID()}@example.invalid`],
    )
    const userId = user.rows[0]!.id
    const scope = await client.query<{ id: string }>(
      `INSERT INTO scope (kind, ref_id) VALUES ('site', $1)
       ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
      [site.id],
    )
    await client.query(
      'INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, $2, $3)',
      [userId, 'ordonnanceur', scope.rows[0]!.id],
    )
    return { siteId: site.id, sectionId, profileId: profile.rows[0]!.id, userId, slotId }
  })
  const gamme = await creerGammePubliee(pool, {
    siteId: base.siteId,
    articleCode: 'ARTICLE-HTTP',
    unit: 'piece',
    revisionCode: 'REV-HTTP',
    revisionVersion: 1,
    routingCode: 'GAMME-HTTP',
    routingVersion: 1,
    steps: [{
      code: 'OP-HTTP',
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
      workforce: [],
      predecessors: [],
    }],
  })
  const order = await creerOF(pool, base.sectionId, {
    quantity: 1,
    unit: 'piece',
    articleRevisionId: gamme.articleRevisionId,
  })
  const release = await libererOF(pool, order.id, {
    routingId: gamme.routingId,
    gammeRevision: 'REV-HTTP',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: reference })
  return {
    ...base,
    orderId: order.id,
    operationId: release.operationIds[0]!,
    articleRevisionId: gamme.articleRevisionId,
    routingId: gamme.routingId,
    reference,
  }
}

async function requeteCreation(monde: MondeHttp, cle: string, label = 'Simulation HTTP') {
  return new NextRequest('http://mespa.invalid/api/v1/simulations', {
    method: 'POST',
    headers: await headersSession(pool, monde.userId, {
      'content-type': 'application/json',
      'idempotency-key': cle,
    }),
    body: JSON.stringify({
      schemaVersion: 1,
      sectionId: monde.sectionId,
      horizonSeconds: 7200,
      profileId: monde.profileId,
      label,
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 5 },
      hypotheses: [],
    }),
  })
}

avecBase('SNP-02 · parcours HTTP positif et contrats consommateurs', () => {
  it('crée depuis la gamme persistée, rejeu à l’identique et refuse les segments client', async () => {
    const monde = await creerMondeHttp()
    const cle = crypto.randomUUID()
    const response = await creerSimulation(await requeteCreation(monde, cle))
    expect(response.status).toBe(202)
    const accepted = SimulationAccepted.parse(await response.json())
    const entree = await enTransaction(pool, client => lireEntreeSimulation(client, accepted.inputId!))
    const input = validerSimulationInputCourante(entree?.payload)
    expect(input.operations.map(operation => operation.id)).toEqual([monde.operationId])
    expect(input.operations[0]!.calculatedRemainingSeconds).toBe(3600)
    expect(input.workOrders[0]!.id).toBe(monde.orderId)

    const rejeu = await creerSimulation(await requeteCreation(monde, cle))
    expect(rejeu.status).toBe(202)
    expect(await rejeu.json()).toEqual(accepted)
    const conflit = await creerSimulation(await requeteCreation(monde, cle, 'Contenu différent'))
    expect(conflit.status).toBe(409)

    const preview = await previsualiserSimulation(new NextRequest(`http://mespa.invalid/api/v1/simulations/${accepted.simulationId}/preview`, {
      method: 'POST',
      headers: await headersSession(pool, monde.userId, { 'content-type': 'application/json' }),
      body: JSON.stringify({ schemaVersion: 1, workOrderIds: [monde.orderId], segmentsProposes: [] }),
    }), { params: Promise.resolve({ id: accepted.simulationId }) })
    expect(preview.status).toBe(422)
    const simulations = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM simulation WHERE section_id = $1',
      [monde.sectionId],
    )
    expect(simulations.rows[0]!.n).toBe(1)
  })
})

avecBase('VER-02 · preuve HTTP et refus sans mutation', () => {
  it('expose la preuve CP-SAT puis refuse preview et apply après altération', async () => {
    await pool.query('TRUNCATE simulation_input CASCADE')
    const monde = await creerMondeHttp()
    const origin = new Date(monde.reference)
    if (origin.getUTCHours() >= 12) origin.setUTCDate(origin.getUTCDate() + 1)
    origin.setUTCHours(12, 0, 0, 0)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(origin)
    try {
      const contexte: ContextePlanification = {
        origineUtcMs: origin.getTime(),
        horizonSeconds: 7_200,
        operations: [{
          id: monde.operationId,
          orderId: monde.orderId,
          durationSeconds: 3_600,
          interruptible: false,
          predecessors: [],
          earliestStartSeconds: 0,
          minDelaySeconds: 0,
          slotIds: [monde.slotId],
          setupSeconds: 0,
          phaseDurations: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
          workforce: [],
          workforcePhases: [],
          pauseRule: 'AUCUNE',
          started: false,
          referenceSegments: [],
          urgent: false,
          createdSeconds: 0,
        }],
        slots: [{ id: monde.slotId, windows: [{ start: 0, end: 7_200 }] }],
        workforcePools: [],
        zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
        nowSeconds: 0,
      }
      await engagerVersionInitiale(pool, {
        sectionId: monde.sectionId,
        acteurId: monde.userId,
        correlationId: crypto.randomUUID(),
        cleIdempotence: crypto.randomUUID(),
        motif: 'Plan initial VER-02 HTTP',
        segments: [{
          operationId: monde.operationId,
          slotId: monde.slotId,
          startAt: origin,
          endAt: new Date(origin.getTime() + 3_600_000),
          phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
        }],
        contexte,
      })

      const creation = await creerSimulation(await requeteCreation(monde, crypto.randomUUID(), 'Simulation VER-02 HTTP'))
      expect(creation.status).toBe(202)
      const accepted = SimulationAccepted.parse(await creation.json())
      const issue = await traiterProchainJob(pool, 'worker-http-ver-02', {
        budgetSeconds: 5,
        pythonPath: process.env.MESPA_PYTHON,
        now: () => origin,
      })
      expect(issue).toEqual({ jobId: accepted.jobId, issue: 'succeeded' })

      const params = { params: Promise.resolve({ id: accepted.simulationId }) }
      const lecture = await lireSimulationHttp(new NextRequest(`http://mespa.invalid/api/v1/simulations/${accepted.simulationId}`, {
        headers: await headersSession(pool, monde.userId),
      }), params)
      expect(lecture.status).toBe(200)
      const vue = await lecture.json()
      expect(vue.resultat.payload.verification).toMatchObject({
        decision: 'ACCEPTED',
        physicalValid: true,
        complete: true,
        engagementCandidate: true,
        optimalityDeclared: true,
        optimalityCertified: false,
        violations: [],
      })
      expect(vue.resultat.payload.verificationScope).toBe('original-snapshot')

      const previewBody = JSON.stringify({ schemaVersion: 1, workOrderIds: [monde.orderId] })
      const previewRequest = async () => new NextRequest(`http://mespa.invalid/api/v1/simulations/${accepted.simulationId}/preview`, {
        method: 'POST',
        headers: await headersSession(pool, monde.userId, { 'content-type': 'application/json' }),
        body: previewBody,
      })
      const preview = await previsualiserSimulation(await previewRequest(), params)
      expect(preview.status).toBe(200)
      const previewToken = (await preview.json()).previewToken as string
      expect(previewToken).toBeTruthy()

      await pool.query(
        `UPDATE simulation_result
         SET payload = jsonb_set(payload, '{verification,correlationId}', to_jsonb($2::text), false)
         WHERE simulation_id = $1`,
        [accepted.simulationId, crypto.randomUUID()],
      )
      const previewAlteree = await previsualiserSimulation(await previewRequest(), params)
      expect(previewAlteree.status).toBe(409)
      const application = await appliquerSimulationHttp(new NextRequest(`http://mespa.invalid/api/v1/simulations/${accepted.simulationId}/apply`, {
        method: 'POST',
        headers: await headersSession(pool, monde.userId, {
          'content-type': 'application/json',
          'idempotency-key': crypto.randomUUID(),
          'if-match': '"plan-1"',
        }),
        body: JSON.stringify({
          schemaVersion: 1,
          workOrderIds: [monde.orderId],
          previewToken,
          reason: 'Application qui doit être refusée après altération VER-02',
        }),
      }), params)
      expect(application.status).toBe(409)

      const etat = await pool.query<{
        versions: number
        previews: number
        consumed: number
        events: number
        receipts: number
        cycle: string
      }>(`
        SELECT
          (SELECT count(*)::int FROM plan_version WHERE section_id = $1) AS versions,
          (SELECT count(*)::int FROM simulation_preview WHERE simulation_id = $2) AS previews,
          (SELECT count(*)::int FROM simulation_preview WHERE simulation_id = $2 AND consumed_at IS NOT NULL) AS consumed,
          (SELECT count(*)::int FROM outbox_message WHERE payload->>'simulationId' = $2::text) AS events,
          (SELECT count(*)::int FROM command_receipt WHERE actor_id = $3 AND command = 'simulation.apply') AS receipts,
          (SELECT cycle FROM simulation WHERE id = $2) AS cycle
      `, [monde.sectionId, accepted.simulationId, monde.userId])
      expect(etat.rows[0]).toEqual({ versions: 1, previews: 1, consumed: 0, events: 0, receipts: 0, cycle: 'DRAFT' })
      const actif = await pool.query<{ start_at: Date }>(
        'SELECT start_at FROM plan_segment_active WHERE section_id = $1 AND operation_id = $2',
        [monde.sectionId, monde.operationId],
      )
      expect(actif.rows).toHaveLength(1)
      expect(actif.rows[0]!.start_at.toISOString()).toBe(origin.toISOString())
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

async function requeteProfil(monde: MondeHttp, method: string, body?: unknown, key?: string) {
  return new NextRequest(`http://mespa.invalid/api/v1/sections/${monde.sectionId}/profiles`, {
    method,
    headers: await headersSession(pool, monde.userId, {
      'content-type': 'application/json',
      ...(key ? { 'idempotency-key': key } : {}),
    }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function creerSecondOFHttp(monde: MondeHttp): Promise<string> {
  const older = await creerOF(pool, monde.sectionId, {
    quantity: 1,
    unit: 'piece',
    articleRevisionId: monde.articleRevisionId,
    dueAt: new Date(monde.reference.getTime() + 3_600_000),
    ref: { source: 'ERP-FICTIF', number: `PRI-HTTP-${crypto.randomUUID()}`, observedAt: monde.reference },
  })
  await libererOF(pool, older.id, {
    routingId: monde.routingId,
    gammeRevision: 'REV-HTTP',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: monde.reference })
  await pool.query(
    `UPDATE work_order SET created_at = $2, due_at = $3,
       urgency_declared = TRUE, urgency_motive = 'Urgence fictive HTTP PRI-02',
       urgency_author_id = $4, urgency_valid_until = $3, urgency_weight = 1
     WHERE id = $1`,
    [monde.orderId, monde.reference, new Date(monde.reference.getTime() + 3_600_000), monde.userId],
  )
  await pool.query(
    'UPDATE work_order SET created_at = $2 WHERE id = $1',
    [older.id, new Date(monde.reference.getTime() - 86_400_000)],
  )
  return older.id
}

function profilInverseHttp() {
  const profile = initialSchedulingProfile('PROFIL-HTTP')
  profile.zones = { frozenUntilSeconds: 0, limitedUntilSeconds: 1 }
  profile.priorities = profile.priorities.map(criterion => {
    if (criterion.code === 'urgency') return { ...criterion, rank: 6, weight: 1 }
    if (criterion.code === 'seniority') return { ...criterion, rank: 3, weight: 10 }
    return criterion
  })
  return profile
}

avecBase('PRI-02 · publication HTTP, droits et rejeu', () => {
  it('refuse sans droit puis publie une version immuable sans réécriture', async () => {
    const monde = await creerMondeHttp()
    const params = { params: Promise.resolve({ id: monde.sectionId }) }
    const initialList = await listerProfilsHttp(await requeteProfil(monde, 'GET'), params)
    expect(initialList.status).toBe(200)
    expect(ProfileListResponse.parse(await initialList.json()).profiles).toHaveLength(1)

    const candidate = profilInverseHttp()
    const command = {
      schemaVersion: 1,
      baseProfileId: monde.profileId,
      reason: 'Inversion fictive HTTP PRI-02',
      profile: candidate,
    }
    const forbidden = await publierProfilHttp(await requeteProfil(monde, 'POST', command, crypto.randomUUID()), params)
    expect(forbidden.status).toBe(403)
    expect((await pool.query('SELECT count(*)::int AS n FROM scheduling_profile WHERE section_id = $1', [monde.sectionId])).rows[0]!.n).toBe(1)

    await pool.query("UPDATE user_role SET role_code = 'admin' WHERE user_id = $1", [monde.userId])
    const key = crypto.randomUUID()
    const published = await publierProfilHttp(await requeteProfil(monde, 'POST', command, key), params)
    expect(published.status).toBe(201)
    const view = PublishProfileResponse.parse(await published.json())
    expect(view).toMatchObject({ version: 2, parentProfileId: monde.profileId, publishedBy: monde.userId })
    const replay = await publierProfilHttp(await requeteProfil(monde, 'POST', command, key), params)
    expect(replay.status).toBe(201)
    expect((await replay.json()).rejoue).toBe(true)
    const stale = await publierProfilHttp(await requeteProfil(monde, 'POST', command, crypto.randomUUID()), params)
    expect(stale.status).toBe(412)
    const finalList = await listerProfilsHttp(await requeteProfil(monde, 'GET'), params)
    expect(ProfileListResponse.parse(await finalList.json()).profiles.map(profile => profile.version)).toEqual([1, 2])
  })
})

avecBase('PRI-02 · aperçu HTTP de deux OF persistés', () => {
  it('inverse le gagnant sans photographie nouvelle et borne le corps', async () => {
    const monde = await creerMondeHttp()
    const olderId = await creerSecondOFHttp(monde)
    const workOrderIds = [monde.orderId, olderId]
    const before = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM simulation_input')
    const preview = async (body: unknown) => apercevoirProfilHttp(new NextRequest(
      `http://mespa.invalid/api/v1/sections/${monde.sectionId}/profiles/preview`,
      {
        method: 'POST',
        headers: await headersSession(pool, monde.userId, { 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      },
    ), { params: Promise.resolve({ id: monde.sectionId }) })
    const common = { schemaVersion: 1, workOrderIds, referenceDate: monde.reference.toISOString(), horizonSeconds: 7200 }
    const initialResponse = await preview({ ...common, profileId: monde.profileId })
    expect(initialResponse.status).toBe(200)
    const initial = ProfilePreviewResponse.parse(await initialResponse.json())
    expect(initial.firstOrderId).toBe(monde.orderId)
    expect(initial.profileVersion).toBe(1)
    const invertedResponse = await preview({ ...common, profile: profilInverseHttp() })
    expect(invertedResponse.status).toBe(200)
    const inverted = ProfilePreviewResponse.parse(await invertedResponse.json())
    expect(inverted.firstOrderId).toBe(olderId)
    expect(inverted.profileId).toBeNull()
    expect(inverted.departingCriteria.length).toBeGreaterThan(0)
    expect((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM simulation_input')).rows[0]!.n).toBe(before.rows[0]!.n)

    const oversized = await apercevoirProfilHttp(new NextRequest(
      `http://mespa.invalid/api/v1/sections/${monde.sectionId}/profiles/preview`,
      {
        method: 'POST',
        headers: await headersSession(pool, monde.userId, { 'content-type': 'application/json', 'content-length': '65537' }),
        body: '{}',
      },
    ), { params: Promise.resolve({ id: monde.sectionId }) })
    expect(oversized.status).toBe(422)
  })
})
