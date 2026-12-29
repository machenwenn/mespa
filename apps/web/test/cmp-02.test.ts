import type { Pool, PoolClient } from 'pg'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_OBJECTIVE_LEVELS,
  DEFAULT_PRIORITY_CRITERIA,
  ScenarioListResponse,
  ScenarioOptionsResponse,
  SimulationAccepted,
  SimulationApplyResponse,
  SimulationPreviewResponse,
  SimulationView,
  VersionListResponse,
} from '@mespa/contracts'
import {
  comparabiliteScenarios,
  calculerIndicateursScenario,
  lireResultatScenario,
  referenceScenario,
  segmentsActifsScenario,
  type ContextePlanification,
} from '@mespa/domain'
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
} from '@mespa/persistence'

import { resoudre } from '../../../solver/adapter/src/index.js'
import { traiterProchainJob } from '../../worker/src/jobs.js'
import { GET as lireJobHttp } from '../app/api/v1/jobs/[id]/route'
import { GET as listerScenariosHttp } from '../app/api/v1/sections/[id]/scenarios/route'
import { GET as optionsScenarioHttp } from '../app/api/v1/sections/[id]/scenario-options/route'
import { GET as versionsHttp } from '../app/api/v1/sections/[id]/versions/route'
import { POST as appliquerSimulationHttp } from '../app/api/v1/simulations/[id]/apply/route'
import { GET as lireSimulationHttp } from '../app/api/v1/simulations/[id]/route'
import { POST as previsualiserSimulationHttp } from '../app/api/v1/simulations/[id]/preview/route'
import { POST as creerSimulationHttp } from '../app/api/v1/simulations/route'
import { POST as previsualiserRestaurationHttp } from '../app/api/v1/versions/[id]/restore-preview/route'
import { headersSession } from './session-helper'

vi.mock('../lib/db', () => ({ getPool: () => pool }))

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL || !process.env.MESPA_PYTHON)
const REFERENCE = new Date('2027-01-11T08:00:00Z')
const HORIZON = 4 * 3600
let pool: Pool
let previousAllowReset: string | undefined
let previousReference: string | undefined

beforeAll(async () => {
  previousAllowReset = process.env.MESPA_BROWSER_ALLOW_RESET
  previousReference = process.env.MESPA_TEST_REFERENCE_DATE
  process.env.MESPA_BROWSER_ALLOW_RESET = '1'
  process.env.MESPA_TEST_REFERENCE_DATE = REFERENCE.toISOString()
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

beforeEach(async () => {
  if (!URL) return
  await pool.query('TRUNCATE simulation_input CASCADE')
})

afterAll(async () => {
  if (previousAllowReset === undefined) delete process.env.MESPA_BROWSER_ALLOW_RESET
  else process.env.MESPA_BROWSER_ALLOW_RESET = previousAllowReset
  if (previousReference === undefined) delete process.env.MESPA_TEST_REFERENCE_DATE
  else process.env.MESPA_TEST_REFERENCE_DATE = previousReference
  await pool?.end()
})

interface MondeCmp02 {
  siteId: string
  sectionId: string
  profileId: string
  resourceId: string
  slotId: string
  orderId: string
  operationId: string
  ordonnanceurId: string
  lecteurId: string
}

async function creerUtilisateur(client: PoolClient, siteId: string, role: string): Promise<string> {
  const user = await client.query<{ id: string }>(
    `INSERT INTO mespa_user (email, display_name, password_hash)
     VALUES ($1, $2, 'hash-fictif') RETURNING id`,
    [`cmp-${crypto.randomUUID()}@example.invalid`, `Utilisateur ${role} CMP-02`],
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

async function creerMonde(options: { interruptible?: boolean } = {}): Promise<MondeCmp02> {
  const base = await enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'UTC')
    const sectionId = await creerSection(client, site.id, 'CMP-02', 'Atelier CMP-02')
    const { resourceId, slotId } = await creerRessource(client, sectionId, 'M-CMP-02', 'Slot CMP-02')
    const profile = await client.query<{ id: string }>(
      `INSERT INTO scheduling_profile (
         section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
       ) VALUES ($1, 'PROFIL-CMP-02', 1, $2, $3, 0, 1) RETURNING id`,
      [sectionId, JSON.stringify(DEFAULT_PRIORITY_CRITERIA), JSON.stringify({ levels: DEFAULT_OBJECTIVE_LEVELS })],
    )
    const calendar = await client.query<{ id: string }>(
      'INSERT INTO calendar (site_id, label) VALUES ($1, $2) RETURNING id',
      [site.id, 'Calendrier CMP-02'],
    )
    const cycle = await client.query<{ id: string }>(
      'INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, $2) RETURNING id',
      [calendar.rows[0]!.id, 'Continu CMP-02'],
    )
    await client.query(
      `INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local)
       VALUES ($1, $2, '00:00', '00:00')`,
      [cycle.rows[0]!.id, [1, 2, 3, 4, 5, 6, 7]],
    )
    await client.query(
      `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [calendar.rows[0]!.id, resourceId, cycle.rows[0]!.id, new Date(REFERENCE.getTime() - 3600_000), new Date(REFERENCE.getTime() + 86_400_000)],
    )
    const ordonnanceurId = await creerUtilisateur(client, site.id, 'ordonnanceur')
    const lecteurId = await creerUtilisateur(client, site.id, 'lecteur')
    return { siteId: site.id, sectionId, profileId: profile.rows[0]!.id, resourceId, slotId, ordonnanceurId, lecteurId }
  })
  const gamme = await creerGammePubliee(pool, {
    siteId: base.siteId,
    articleCode: 'ARTICLE-CMP-02',
    unit: 'piece',
    revisionCode: 'REV-CMP-02',
    revisionVersion: 1,
    routingCode: 'GAMME-CMP-02',
    routingVersion: 1,
    steps: [{
      code: 'OP-CMP-02', position: 1, quantityReference: 1, quantityUnit: 'piece',
      rawTimeSeconds: 3600, rawTimeUnit: 'second', setupSeconds: 0, startupSeconds: 0,
      efficiencyRatio: 1, efficiencyUnit: 'ratio', interruptible: options.interruptible ?? false, pauseRule: 'AUCUNE',
      slotIds: [base.slotId], workforce: [], predecessors: [],
    }],
  })
  const order = await creerOF(pool, base.sectionId, {
    quantity: 1,
    unit: 'piece',
    articleRevisionId: gamme.articleRevisionId,
    dueAt: new Date(REFERENCE.getTime() + 2 * 3600_000),
    ref: { source: 'CMP-02', number: 'OF-CMP-02', observedAt: REFERENCE },
  })
  const released = await libererOF(pool, order.id, {
    routingId: gamme.routingId,
    gammeRevision: 'REV-CMP-02',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: REFERENCE })
  const operationId = released.operationIds[0]!
  const contexte: ContextePlanification = {
    origineUtcMs: REFERENCE.getTime(),
    horizonSeconds: HORIZON,
    operations: [{
      id: operationId, orderId: order.id, durationSeconds: 3600, interruptible: options.interruptible ?? false,
      predecessors: [], earliestStartSeconds: 0, minDelaySeconds: 0, slotIds: [base.slotId],
      setupSeconds: 0, phaseDurations: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
      workforce: [], workforcePhases: [], pauseRule: 'AUCUNE', started: false,
      referenceSegments: [], urgent: false, createdSeconds: 0, dueSeconds: 7200,
    }],
    slots: [{ id: base.slotId, windows: [{ start: 0, end: HORIZON }] }],
    workforcePools: [],
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
    nowSeconds: 0,
  }
  await engagerVersionInitiale(pool, {
    sectionId: base.sectionId,
    acteurId: base.ordonnanceurId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Plan initial CMP-02',
    segments: [{
      operationId,
      slotId: base.slotId,
      startAt: REFERENCE,
      endAt: new Date(REFERENCE.getTime() + 3600_000),
      phases: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
    }],
    contexte,
  })
  return { ...base, orderId: order.id, operationId }
}

async function creerVariante(monde: MondeCmp02, label: string, deterministicTimeBudget?: number): Promise<SimulationAccepted> {
  const response = await creerSimulationHttp(new NextRequest('http://mespa.invalid/api/v1/simulations', {
    method: 'POST',
    headers: await headersSession(pool, monde.ordonnanceurId, {
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    }),
    body: JSON.stringify({
      schemaVersion: 1,
      sectionId: monde.sectionId,
      horizonSeconds: HORIZON,
      profileId: monde.profileId,
      workOrderIds: [monde.orderId],
      label,
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 5, deterministicTimeBudget },
      hypotheses: [],
    }),
  }))
  expect(response.status).toBe(202)
  return SimulationAccepted.parse(await response.json())
}

async function lireDetail(monde: MondeCmp02, simulationId: string, userId = monde.ordonnanceurId) {
  const response = await lireSimulationHttp(new NextRequest(`http://mespa.invalid/api/v1/simulations/${simulationId}`, {
    headers: await headersSession(pool, userId),
  }), { params: Promise.resolve({ id: simulationId }) })
  expect(response.status).toBe(200)
  return SimulationView.parse(await response.json())
}

avecBase('CMP-02 · scénarios persistés, obsolescence et droits', () => {
  it('relit deux calculs, applique une variante et rend l’autre obsolète sans droit lecteur', async () => {
    const monde = await creerMonde()
    const premiere = await creerVariante(monde, 'Variante A CMP-02')
    const seconde = await creerVariante(monde, 'Variante B CMP-02')
    for (const [index, accepted] of [premiere, seconde].entries()) {
      const issue = await traiterProchainJob(pool, `worker-cmp-02-${index}`, {
        pythonPath: process.env.MESPA_PYTHON,
        now: () => REFERENCE,
      })
      expect(issue).toEqual({ jobId: accepted.jobId, issue: 'succeeded' })
    }

    const paramsSection = { params: Promise.resolve({ id: monde.sectionId }) }
    const listeResponse = await listerScenariosHttp(new NextRequest(
      `http://mespa.invalid/api/v1/sections/${monde.sectionId}/scenarios?limit=20`,
      { headers: await headersSession(pool, monde.ordonnanceurId) },
    ), paramsSection)
    expect(listeResponse.status).toBe(200)
    const liste = ScenarioListResponse.parse(await listeResponse.json())
    expect(liste.scenarios).toHaveLength(2)
    expect(liste.scenarios.map(scenario => scenario.job.state)).toEqual(['SUCCEEDED', 'SUCCEEDED'])
    expect(liste.scenarios.every(scenario => scenario.job.progress === null)).toBe(true)
    expect(liste.scenarios.every(scenario => scenario.job.budgetSeconds === 5)).toBe(true)
    const firstPageResponse = await listerScenariosHttp(new NextRequest(
      `http://mespa.invalid/api/v1/sections/${monde.sectionId}/scenarios?limit=1`,
      { headers: await headersSession(pool, monde.ordonnanceurId) },
    ), paramsSection)
    expect(firstPageResponse.status).toBe(200)
    const firstPage = ScenarioListResponse.parse(await firstPageResponse.json())
    expect(firstPage.scenarios).toHaveLength(1)
    expect(firstPage.nextCursor).toBeDefined()
    const secondPageResponse = await listerScenariosHttp(new NextRequest(
      `http://mespa.invalid/api/v1/sections/${monde.sectionId}/scenarios?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
      { headers: await headersSession(pool, monde.ordonnanceurId) },
    ), paramsSection)
    expect(secondPageResponse.status).toBe(200)
    const secondPage = ScenarioListResponse.parse(await secondPageResponse.json())
    expect(secondPage.scenarios).toHaveLength(1)
    expect(secondPage.nextCursor).toBeUndefined()
    expect(new Set([...firstPage.scenarios, ...secondPage.scenarios].map(scenario => scenario.simulationId))).toEqual(new Set([premiere.simulationId, seconde.simulationId]))

    const detailA = await lireDetail(monde, premiere.simulationId)
    const detailB = await lireDetail(monde, seconde.simulationId)
    expect(detailA.input?.operations.map(operation => operation.id)).toEqual([monde.operationId])
    expect(detailA.resultat?.verification).toMatchObject({ decision: 'ACCEPTED', engagementCandidate: true })
    const resultatA = lireResultatScenario(detailA.resultat?.payload)
    const resultatB = lireResultatScenario(detailB.resultat?.payload)
    expect(resultatA?.segments).toHaveLength(1)
    expect(resultatB?.segments).toHaveLength(1)
    expect(resultatA?.orderExplanations).toHaveLength(1)
    expect(detailA.input && comparabiliteScenarios(referenceScenario(detailA.input), referenceScenario(detailB.input!)).comparable).toBe(true)
    if (detailA.input && resultatA) {
      const indicateurs = calculerIndicateursScenario(detailA.input, resultatA.segments, segmentsActifsScenario(detailA.input))
      expect(indicateurs.ofIncomplets).toBe(0)
      expect(indicateurs.retardCumuleSeconds).toBe(0)
    }

    const jobResponse = await lireJobHttp(new NextRequest(`http://mespa.invalid/api/v1/jobs/${premiere.jobId}`, {
      headers: await headersSession(pool, monde.ordonnanceurId),
    }), { params: Promise.resolve({ id: premiere.jobId }) })
    expect(jobResponse.status).toBe(200)
    expect(await jobResponse.json()).toMatchObject({ state: 'SUCCEEDED', progress: null, budgetSeconds: 5 })

    const optionsResponse = await optionsScenarioHttp(new NextRequest(
      `http://mespa.invalid/api/v1/sections/${monde.sectionId}/scenario-options`,
      { headers: await headersSession(pool, monde.lecteurId) },
    ), paramsSection)
    expect(optionsResponse.status).toBe(200)
    const options = ScenarioOptionsResponse.parse(await optionsResponse.json())
    expect(options.workOrders).toEqual([expect.objectContaining({ id: monde.orderId, reference: 'OF-CMP-02', operationCount: 1 })])
    expect(options.resources).toEqual([expect.objectContaining({ id: monde.resourceId })])

    const previewResponse = await previsualiserSimulationHttp(new NextRequest(
      `http://mespa.invalid/api/v1/simulations/${premiere.simulationId}/preview`,
      {
        method: 'POST',
        headers: await headersSession(pool, monde.ordonnanceurId, { 'content-type': 'application/json' }),
        body: JSON.stringify({ schemaVersion: 1, workOrderIds: [monde.orderId] }),
      },
    ), { params: Promise.resolve({ id: premiere.simulationId }) })
    expect(previewResponse.status).toBe(200)
    const preview = SimulationPreviewResponse.parse(await previewResponse.json())
    expect(preview.indicators.delta).toHaveProperty('operationsDeplaceesParZone')
    expect(preview.indicators.delta).toHaveProperty('ratioChargeParSlot')

    const applyResponse = await appliquerSimulationHttp(new NextRequest(
      `http://mespa.invalid/api/v1/simulations/${premiere.simulationId}/apply`,
      {
        method: 'POST',
        headers: await headersSession(pool, monde.ordonnanceurId, {
          'content-type': 'application/json',
          'if-match': '"plan-1"',
          'idempotency-key': crypto.randomUUID(),
        }),
        body: JSON.stringify({
          schemaVersion: 1,
          workOrderIds: [monde.orderId],
          previewToken: preview.previewToken,
          reason: 'Application CMP-02 de la variante A',
        }),
      },
    ), { params: Promise.resolve({ id: premiere.simulationId }) })
    expect(applyResponse.status).toBe(200)
    expect(SimulationApplyResponse.parse(await applyResponse.json())).toMatchObject({ planVersion: 2 })

    const apresResponse = await listerScenariosHttp(new NextRequest(
      `http://mespa.invalid/api/v1/sections/${monde.sectionId}/scenarios`,
      { headers: await headersSession(pool, monde.lecteurId) },
    ), paramsSection)
    expect(apresResponse.status).toBe(200)
    const apres = ScenarioListResponse.parse(await apresResponse.json())
    expect(apres.scenarios.find(scenario => scenario.simulationId === premiere.simulationId)?.cycle).toBe('APPLIED')
    expect(apres.scenarios.find(scenario => scenario.simulationId === seconde.simulationId)?.cycle).toBe('STALE')
    const staleEvent = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM outbox_message
       WHERE event_type = 'simulation.stale' AND payload->'simulationIds' ? $1`,
      [seconde.simulationId],
    )
    expect(staleEvent.rows[0]!.n).toBe(1)

    const detailLecteur = await lireDetail(monde, seconde.simulationId, monde.lecteurId)
    expect(detailLecteur.cycle).toBe('STALE')
    expect(detailLecteur.permissions).not.toContain('aps.apply')
    const refusLecteur = await appliquerSimulationHttp(new NextRequest(
      `http://mespa.invalid/api/v1/simulations/${premiere.simulationId}/apply`,
      {
        method: 'POST',
        headers: await headersSession(pool, monde.lecteurId, {
          'content-type': 'application/json',
          'if-match': '"plan-2"',
          'idempotency-key': crypto.randomUUID(),
        }),
        body: JSON.stringify({
          schemaVersion: 1,
          workOrderIds: [monde.orderId],
          previewToken: preview.previewToken,
          reason: 'Application interdite au lecteur CMP-02',
        }),
      },
    ), { params: Promise.resolve({ id: premiere.simulationId }) })
    expect(refusLecteur.status).toBe(403)

    const versionsResponse = await versionsHttp(new NextRequest(
      `http://mespa.invalid/api/v1/sections/${monde.sectionId}/versions`,
      { headers: await headersSession(pool, monde.lecteurId) },
    ), paramsSection)
    expect(versionsResponse.status).toBe(200)
    const versions = VersionListResponse.parse(await versionsResponse.json())
    expect(versions.versions).toHaveLength(2)
    expect(versions.versions[1]).toMatchObject({
      version: 2,
      parentVersion: 1,
      source: 'aps',
      simulationId: premiere.simulationId,
      profileId: monde.profileId,
      actorName: 'Utilisateur ordonnanceur CMP-02',
    })
    expect(versions.versions[1]?.parameters).toMatchObject({ seed: 42, timeBudgetSeconds: 5 })
    expect(await pool.query('SELECT version FROM plan_version WHERE section_id = $1 ORDER BY version', [monde.sectionId])).toMatchObject({ rowCount: 2 })
  }, 30_000)

  it('conserve le budget déterministe distinct du budget mural dans la photographie', async () => {
    const monde = await creerMonde()
    const accepted = await creerVariante(monde, 'Budget déterministe CMP-02', 0.0001)
    const detail = await lireDetail(monde, accepted.simulationId)
    expect(detail.input?.parameters).toMatchObject({ timeBudgetSeconds: 5, deterministicTimeBudget: 0.0001 })
    expect(detail.job.budgetSeconds).toBe(5)
  }, 30_000)

  it('expose RUNNING pendant le vrai calcul puis SUCCEEDED sans progression inventée', async () => {
    const monde = await creerMonde()
    const accepted = await creerVariante(monde, 'Suivi RUNNING CMP-02')
    let ouvrir!: () => void
    const barrier = new Promise<void>(resolve => { ouvrir = resolve })
    let signaler!: () => void
    const started = new Promise<void>(resolve => { signaler = resolve })
    const pending = traiterProchainJob(pool, 'worker-cmp-02-running', {
      pythonPath: process.env.MESPA_PYTHON,
      now: () => REFERENCE,
      resolveur: async (cas, options) => {
        signaler()
        await barrier
        return resoudre(cas, options)
      },
    })
    await started
    try {
      const response = await lireJobHttp(new NextRequest(`http://mespa.invalid/api/v1/jobs/${accepted.jobId}`, {
        headers: await headersSession(pool, monde.ordonnanceurId),
      }), { params: Promise.resolve({ id: accepted.jobId }) })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ state: 'RUNNING', progress: null, attempt: 1 })
      expect((await lireDetail(monde, accepted.simulationId)).job).toMatchObject({ state: 'RUNNING', progress: null })
    } finally {
      ouvrir()
    }
    expect(await pending).toEqual({ jobId: accepted.jobId, issue: 'succeeded' })
  }, 30_000)

  it('refuse une restauration multisegment sans phases au lieu d’inventer leur répartition', async () => {
    const monde = await creerMonde({ interruptible: true })
    const version = await pool.query<{ id: string }>('SELECT id FROM plan_version WHERE section_id = $1', [monde.sectionId])
    const versionId = version.rows[0]!.id
    const firstEnd = new Date(REFERENCE.getTime() + 1800_000)
    const secondStart = new Date(REFERENCE.getTime() + 3600_000)
    const secondEnd = new Date(REFERENCE.getTime() + 5400_000)
    await pool.query('UPDATE plan_segment SET start_at = $2, end_at = $3, phases = NULL WHERE version_id = $1', [versionId, REFERENCE, firstEnd])
    await pool.query(
      `INSERT INTO plan_segment (version_id, operation_id, slot_id, start_at, end_at, phases)
       SELECT version_id, operation_id, slot_id, $2, $3, NULL FROM plan_segment WHERE version_id = $1`,
      [versionId, secondStart, secondEnd],
    )
    await pool.query('UPDATE plan_segment_active SET start_at = $2, end_at = $3, phases = NULL WHERE version_id = $1', [versionId, REFERENCE, firstEnd])
    await pool.query(
      `INSERT INTO plan_segment_active (section_id, version_id, operation_id, slot_id, start_at, end_at, phases)
       SELECT section_id, version_id, operation_id, slot_id, $2, $3, NULL FROM plan_segment_active WHERE version_id = $1`,
      [versionId, secondStart, secondEnd],
    )

    const response = await previsualiserRestaurationHttp(new NextRequest(`http://mespa.invalid/api/v1/versions/${versionId}/restore-preview`, {
      method: 'POST',
      headers: await headersSession(pool, monde.ordonnanceurId, { 'content-type': 'application/json' }),
      body: JSON.stringify({ schemaVersion: 1, reason: 'Legacy multisegment sans phases CMP-02' }),
    }), { params: Promise.resolve({ id: versionId }) })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      code: 'CONFLICT',
      violations: [expect.objectContaining({ code: 'PHASE_DURATION_MISMATCH' })],
    })
    expect(await pool.query('SELECT count(*)::int AS n FROM plan_version WHERE section_id = $1', [monde.sectionId])).toMatchObject({ rows: [{ n: 1 }] })
    expect(await pool.query('SELECT count(*)::int AS n FROM plan_restore_preview WHERE target_version_id = $1', [versionId])).toMatchObject({ rows: [{ n: 0 }] })
  }, 30_000)
})
