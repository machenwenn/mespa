import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool, PoolClient } from 'pg'

import { empreinteMetierSimulation, type CreateSimulation } from '@mespa/contracts'
import type { EtapeGamme } from '@mespa/domain'

import {
  construirePhotographieDansTransaction,
  creerGammePubliee,
  creerOF,
  creerPool,
  creerPoolEffectif,
  creerRessource,
  creerSection,
  creerSite,
  enTransaction,
  engagerVersionInitiale,
  libererOF,
  lireEntreeSimulation,
  relirePhotographieSimulationDansTransaction,
  soumettreSimulationServeur,
  type ConstructionPhotographie,
  type SoumissionSimulation,
} from '../src/index.js'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)
const REFERENCE = new Date('2027-01-11T07:00:00Z')
const HORIZON = 86_400

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

beforeEach(async () => {
  if (!URL) return
  await pool.query('TRUNCATE simulation_input CASCADE')
  await pool.query('DELETE FROM command_receipt')
})

afterAll(async () => {
  await pool?.end()
})

interface Monde {
  siteId: string
  sectionId: string
  otherSectionId: string
  resourceId: string
  slotId: string
  otherResourceId: string
  otherSlotId: string
  poolId: string
  externalPoolId: string
  profileId: string
  calendarId: string
  userId: string
  orderId: string
  operationIds: string[]
  otherOrderId: string
  otherOperationId: string
}

async function creerUtilisateur(client: PoolClient, siteId: string): Promise<string> {
  const user = await client.query<{ id: string }>(
    `INSERT INTO mespa_user (email, display_name, password_hash)
     VALUES ($1, 'Ordonnanceur SNP-02', 'hash-fictif') RETURNING id`,
    [`snp-${crypto.randomUUID()}@example.invalid`],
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

function etape(
  code: string,
  position: number,
  rawTimeSeconds: number,
  slotId: string,
  poolId: string,
  predecessors: { code: string; delaySeconds: number }[] = [],
): EtapeGamme {
  return {
    code,
    position,
    quantityReference: 1,
    quantityUnit: 'piece',
    rawTimeSeconds,
    rawTimeUnit: 'second',
    setupSeconds: 0,
    startupSeconds: 0,
    efficiencyRatio: 1,
    efficiencyUnit: 'ratio',
    interruptible: false,
    pauseRule: 'AUCUNE',
    setupKey: 'SERIE-SNP',
    slotIds: [slotId],
    workforce: [{ poolId, setup: 0, startup: 0, run: 1 }],
    predecessors: predecessors.map(predecessor => ({
      code: predecessor.code,
      delaySeconds: predecessor.delaySeconds,
      delayUnit: 'second',
    })),
  }
}

async function creerMonde(): Promise<Monde> {
  const base = await enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
    const sectionId = await creerSection(client, site.id, 'SNP-A', 'Section SNP A')
    const otherSectionId = await creerSection(client, site.id, 'SNP-B', 'Section SNP B')
    const { resourceId, slotId } = await creerRessource(client, sectionId, 'M-SNP-A', 'Slot SNP A', 'machine', 'SERIE-SNP')
    const { resourceId: otherResourceId, slotId: otherSlotId } = await creerRessource(client, otherSectionId, 'M-SNP-B', 'Slot SNP B')
    const poolId = await creerPoolEffectif(client, sectionId, 'EQUIPE-PARTAGEE')
    const externalPoolId = await creerPoolEffectif(client, otherSectionId, 'EQUIPE-NON-PARTAGEE')
    await client.query('INSERT INTO workforce_pool_section (pool_id, section_id) VALUES ($1, $2)', [poolId, otherSectionId])
    await client.query(
      'INSERT INTO staffing_window (pool_id, start_at, end_at, headcount) VALUES ($1, $2, $3, 2)',
      [poolId, new Date(REFERENCE.getTime() - 3_600_000), new Date(REFERENCE.getTime() + 30 * HORIZON * 1000)],
    )
    await client.query(
      'INSERT INTO staffing_window (pool_id, start_at, end_at, headcount) VALUES ($1, $2, $3, 20)',
      [externalPoolId, new Date(REFERENCE.getTime() - 3_600_000), new Date(REFERENCE.getTime() + 30 * HORIZON * 1000)],
    )
    const profile = await client.query<{ id: string }>(
      `INSERT INTO scheduling_profile (
         section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
       ) VALUES ($1, 'PROFIL-SNP', 1, $2, $3, 86400, 259200) RETURNING id`,
      [
        sectionId,
        JSON.stringify([
          { rank: 1, code: 'started', weight: 0 },
          { rank: 2, code: 'locked', weight: 0 },
          { rank: 3, code: 'urgency', weight: 10 },
          { rank: 4, code: 'latenessRisk', weight: 5 },
          { rank: 5, code: 'dueDate', weight: 2 },
          { rank: 6, code: 'seniority', weight: 1 },
        ]),
        JSON.stringify({ levels: [{ name: 'weightedTardiness', weight: 1 }] }),
      ],
    )
    const calendar = await client.query<{ id: string }>(
      'INSERT INTO calendar (site_id, label) VALUES ($1, $2) RETURNING id',
      [site.id, 'Calendrier SNP-02'],
    )
    const calendarId = calendar.rows[0]!.id
    const cycle = await client.query<{ id: string }>(
      'INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, $2) RETURNING id',
      [calendarId, 'Journée SNP'],
    )
    await client.query(
      `INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local)
       VALUES ($1, $2, '08:00', '18:00')`,
      [cycle.rows[0]!.id, [1, 2, 3, 4, 5]],
    )
    const resources = await client.query<{ id: string }>(
      'SELECT id FROM resource WHERE id = $1 OR section_id = $2 ORDER BY id',
      [resourceId, otherSectionId],
    )
    for (const resource of resources.rows) {
      await client.query(
        `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [calendarId, resource.id, cycle.rows[0]!.id, new Date(REFERENCE.getTime() - HORIZON * 1000), new Date(REFERENCE.getTime() + 30 * HORIZON * 1000)],
      )
    }
    const userId = await creerUtilisateur(client, site.id)
    return {
      siteId: site.id,
      sectionId,
      otherSectionId,
      resourceId,
      slotId,
      otherResourceId,
      otherSlotId,
      poolId,
      externalPoolId,
      profileId: profile.rows[0]!.id,
      calendarId,
      userId,
    }
  })

  const gamme = await creerGammePubliee(pool, {
    siteId: base.siteId,
    articleCode: 'ARTICLE-SNP-02',
    unit: 'piece',
    revisionCode: 'REV-SNP-02',
    revisionVersion: 1,
    routingCode: 'GAM-02',
    routingVersion: 1,
    steps: [
      etape('OP-10', 1, 7_200, base.slotId, base.poolId),
      etape('OP-20', 2, 18_000, base.slotId, base.poolId, [{ code: 'OP-10', delaySeconds: 0 }]),
      etape('OP-30', 3, 3_600, base.slotId, base.poolId, [{ code: 'OP-20', delaySeconds: 0 }]),
      etape('OP-40', 4, 10_800, base.slotId, base.poolId, [{ code: 'OP-30', delaySeconds: 0 }]),
    ],
  })
  const order = await creerOF(pool, base.sectionId, {
    quantity: 1,
    unit: 'piece',
    articleRevisionId: gamme.articleRevisionId,
    dueAt: new Date(REFERENCE.getTime() + 2 * HORIZON * 1000),
    ref: { source: 'ERP-FICTIF', number: `SNP-${crypto.randomUUID()}`, observedAt: REFERENCE },
  })
  const release = await libererOF(pool, order.id, {
    routingId: gamme.routingId,
    gammeRevision: 'REV-SNP-02',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: REFERENCE })

  const otherStep = etape('OP-B', 1, 3_600, base.otherSlotId, base.poolId)
  otherStep.workforce.push({ poolId: base.externalPoolId, setup: 0, startup: 0, run: 9 })
  const otherGamme = await creerGammePubliee(pool, {
    siteId: base.siteId,
    articleCode: 'ARTICLE-SNP-B',
    unit: 'piece',
    revisionCode: 'REV-SNP-B',
    revisionVersion: 1,
    routingCode: 'GAMME-SNP-B',
    routingVersion: 1,
    steps: [otherStep],
  })
  const otherOrder = await creerOF(pool, base.otherSectionId, {
    quantity: 1,
    unit: 'piece',
    articleRevisionId: otherGamme.articleRevisionId,
  })
  const otherRelease = await libererOF(pool, otherOrder.id, {
    routingId: otherGamme.routingId,
    gammeRevision: 'REV-SNP-B',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: REFERENCE })

  await engagerVersionInitiale(pool, {
    sectionId: base.otherSectionId,
    acteurId: base.userId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Engagement externe SNP-02',
    segments: [{
      operationId: otherRelease.operationIds[0]!,
      slotId: base.otherSlotId,
      startAt: new Date(REFERENCE.getTime() + 3_600_000),
      endAt: new Date(REFERENCE.getTime() + 7_200_000),
      phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
    }],
    contexte: {
      origineUtcMs: REFERENCE.getTime(),
      horizonSeconds: HORIZON,
      operations: [{
        id: otherRelease.operationIds[0]!,
        orderId: otherOrder.id,
        durationSeconds: 3_600,
        interruptible: false,
        minDelaySeconds: 0,
        slotIds: [base.otherSlotId],
        setupSeconds: 0,
        phaseDurations: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
        workforce: [{ poolId: base.poolId, count: 1 }, { poolId: base.externalPoolId, count: 9 }],
        workforcePhases: [
          { poolId: base.poolId, setup: 0, startup: 0, run: 1 },
          { poolId: base.externalPoolId, setup: 0, startup: 0, run: 9 },
        ],
        started: false,
        createdSeconds: 0,
      }],
      slots: [{ id: base.otherSlotId, windows: [{ start: 0, end: 36_000 }] }],
      workforcePools: [
        { poolId: base.poolId, start: 0, end: HORIZON, headcount: 2 },
        { poolId: base.externalPoolId, start: 0, end: HORIZON, headcount: 20 },
      ],
      zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
      nowSeconds: 0,
    },
  })

  return {
    ...base,
    orderId: order.id,
    operationIds: release.operationIds,
    otherOrderId: otherOrder.id,
    otherOperationId: otherRelease.operationIds[0]!,
  }
}

function construction(monde: Monde, partiel: Partial<ConstructionPhotographie> = {}): ConstructionPhotographie {
  return {
    sectionId: monde.sectionId,
    acteurId: monde.userId,
    correlationId: crypto.randomUUID(),
    referenceDate: REFERENCE,
    horizonSeconds: HORIZON,
    profileId: monde.profileId,
    parameters: { seed: 42, threads: 1, timeBudgetSeconds: 30 },
    hypotheses: [],
    ...partiel,
  }
}

function soumission(monde: Monde, cleIdempotence: string, partiel: Partial<SoumissionSimulation> = {}): SoumissionSimulation {
  const commande: CreateSimulation = {
    schemaVersion: 1,
    sectionId: monde.sectionId,
    horizonSeconds: HORIZON,
    profileId: monde.profileId,
    label: 'Photographie SNP-02',
    parameters: { seed: 42, threads: 1, timeBudgetSeconds: 30 },
    hypotheses: [],
  }
  return {
    acteurId: monde.userId,
    correlationId: crypto.randomUUID(),
    cleIdempotence,
    commande,
    referenceDate: REFERENCE,
    ...partiel,
  }
}

avecBase('SNP-02 · photographie APS serveur', () => {
  it('construit GAM-02 et les engagements utiles avec empreinte stable et rejeu exact', async () => {
    const monde = await creerMonde()
    const cle = crypto.randomUUID()
    const premiere = await soumettreSimulationServeur(pool, soumission(monde, cle))
    const correlationInitiale = premiere.correlationId
    const inputInitial = premiere.inputId
    const revisionInitiale = premiere.revision

    const rejeu = await soumettreSimulationServeur(pool, soumission(monde, cle, {
      correlationId: crypto.randomUUID(),
      referenceDate: new Date(REFERENCE.getTime() + 1000),
    }))
    expect(rejeu.rejoue).toBe(true)
    expect(rejeu.correlationId).toBe(correlationInitiale)
    expect(rejeu.inputId).toBe(inputInitial)
    expect(rejeu.revision).toBe(revisionInitiale)
    await expect(soumettreSimulationServeur(pool, soumission(monde, cle, {
      commande: { ...soumission(monde, cle).commande, label: 'Contenu différent' },
    }))).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })

    const seconde = await soumettreSimulationServeur(pool, soumission(monde, crypto.randomUUID(), {
      commande: { ...soumission(monde, crypto.randomUUID()).commande, label: 'Libellé sans incidence' },
    }))
    expect(seconde.businessFingerprint).toBe(premiere.businessFingerprint)
    expect(seconde.parametersFingerprint).toBe(premiere.parametersFingerprint)
    expect(seconde.revision).toBe(premiere.revision)
    expect(seconde.inputId).not.toBe(premiere.inputId)

    const input = premiere.photographie!
    expect(input.operations).toHaveLength(4)
    expect(input.operations.map(operation => operation.id).sort()).toEqual([...monde.operationIds].sort())
    expect(input.operations.reduce((total, operation) => total + operation.calculatedRemainingSeconds!, 0)).toBe(39_600)
    expect(input.operations.flatMap(operation => operation.predecessors)).toHaveLength(3)
    expect(input.operations.every(operation => operation.workforceNeeds[0]?.poolId === monde.poolId)).toBe(true)
    expect(input.externalCommitments).toHaveLength(1)
    expect(input.externalCommitments![0]).toMatchObject({
      sectionId: monde.otherSectionId,
      operationId: monde.otherOperationId,
      orderId: monde.otherOrderId,
      resourceId: monde.otherResourceId,
      poolIds: [monde.poolId],
    })
    expect(input.externalCommitments![0]!.workforceNeeds).toEqual([
      { poolId: monde.poolId, setup: 0, startup: 0, run: 1 },
    ])
    expect(input.externalCommitments![0]!.workforceNeeds).not.toContainEqual(expect.objectContaining({ poolId: monde.externalPoolId }))
    expect(input.externalCommitments![0]!.phases).toEqual({ setup: 0, startup: 0, run: 3_600, unallocated: 0 })
    expect(input.sourceRevision).toEqual({ planVersion: 0, planVersionId: null })
    expect(input.resources[0]!.slots[0]!.windows!.length).toBeGreaterThan(0)
    expect(input.resources[0]!.slots[0]!.initialSetupKey).toBe('SERIE-SNP')
    expect(input.workOrders[0]!.snapshotId).toBeTruthy()

    const desordonne = structuredClone(input)
    desordonne.operations.reverse()
    desordonne.workOrders.reverse()
    desordonne.resources.reverse()
    desordonne.workforcePools.reverse()
    expect(empreinteMetierSimulation(desordonne)).toBe(premiere.businessFingerprint)

    const stockee = await enTransaction(pool, client => lireEntreeSimulation(client, premiere.inputId))
    expect(stockee?.businessFingerprint).toBe(premiere.businessFingerprint)
    expect(stockee?.parametersFingerprint).toBe(premiere.parametersFingerprint)
    await expect(pool.query('UPDATE simulation_input SET payload = payload WHERE id = $1', [premiere.inputId])).rejects.toThrow(/immuable/)
    const simulations = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM simulation WHERE section_id = $1',
      [monde.sectionId],
    )
    expect(simulations.rows[0]!.n).toBe(2)
    const engagements = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM plan_segment_active WHERE section_id = ANY($1::uuid[])',
      [[monde.sectionId, monde.otherSectionId]],
    )
    expect(engagements.rows[0]!.n).toBe(1)
  })

  it('lit entièrement l’état avant ou après une maintenance concurrente', async () => {
    const monde = await creerMonde()
    const blocker = await pool.connect()
    let constructionEnCours: Promise<unknown> | undefined
    try {
      await blocker.query('BEGIN')
      await blocker.query('LOCK TABLE work_order IN ACCESS EXCLUSIVE MODE')
      constructionEnCours = enTransaction(pool, client => construirePhotographieDansTransaction(client, construction(monde)), {
        isolationLevel: 'REPEATABLE READ',
      })
      let bloque = false
      for (let tentative = 0; tentative < 100 && !bloque; tentative += 1) {
        const attente = await pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`,
        )
        bloque = attente.rows[0]!.n > 0
        if (!bloque) await new Promise(resolve => setTimeout(resolve, 20))
      }
      expect(bloque).toBe(true)
      const maintenanceId = crypto.randomUUID()
      await pool.query(
        `INSERT INTO calendar_exception (id, calendar_id, kind, start_at, end_at, label)
         VALUES ($1, $2, 'maintenance', $3, $4, 'Maintenance concurrente SNP-02')`,
        [maintenanceId, monde.calendarId, new Date(REFERENCE.getTime() + 3_600_000), new Date(REFERENCE.getTime() + 7_200_000)],
      )
      await blocker.query('COMMIT')
      const avant = (await constructionEnCours) as Awaited<ReturnType<typeof construirePhotographieDansTransaction>>
      constructionEnCours = undefined
      expect(avant.input.calendars.flatMap(calendar => calendar.exceptions).some(exception => exception.id === maintenanceId)).toBe(false)

      const apres = await enTransaction(pool, client => construirePhotographieDansTransaction(client, construction(monde)), {
        isolationLevel: 'REPEATABLE READ',
      })
      expect(apres.input.calendars.flatMap(calendar => calendar.exceptions).some(exception => exception.id === maintenanceId)).toBe(true)
      expect(apres.businessFingerprint).not.toBe(avant.businessFingerprint)
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined)
      blocker.release()
      await constructionEnCours?.catch(() => undefined)
    }
  })

  it('isole les variantes, revalide leurs conditions et annule tout sur panne du job', async () => {
    const monde = await creerMonde()
    const parent = await soumettreSimulationServeur(pool, soumission(monde, crypto.randomUUID()))
    const hypothesePanne = {
      kind: 'breakdown' as const,
      label: 'Panne fictive SNP-02',
      detail: 'Indisponibilité simulée sans écriture maître',
      resourceId: monde.resourceId,
      startAt: new Date(REFERENCE.getTime() + 3_600_000).toISOString(),
      endAt: new Date(REFERENCE.getTime() + 7_200_000).toISOString(),
    }
    const hypotheseUrgence = {
      kind: 'urgency' as const,
      label: 'Urgence fictive SNP-02',
      detail: 'Priorité simulée sans écriture maître',
      workOrderId: monde.orderId,
      weight: 5,
      validUntil: new Date(REFERENCE.getTime() + HORIZON * 1000).toISOString(),
    }
    const variante = await soumettreSimulationServeur(pool, soumission(monde, crypto.randomUUID(), {
      commande: {
        ...soumission(monde, crypto.randomUUID()).commande,
        parentSimulationId: parent.simulationId,
        hypotheses: [hypothesePanne, hypotheseUrgence],
      },
    }))
    expect(variante.photographie?.parameters.hypotheses).toHaveLength(2)
    expect(variante.photographie?.parameters.hypotheses.every(hypothesis => hypothesis.id)).toBe(true)
    expect(variante.photographie?.scenarioDiff?.changes).toHaveLength(2)
    expect(variante.photographie?.calendars.flatMap(calendar => calendar.exceptions)).toEqual([])
    const maitre = await pool.query<{ urgency_declared: boolean }>(
      'SELECT urgency_declared FROM work_order WHERE id = $1',
      [monde.orderId],
    )
    expect(maitre.rows[0]!.urgency_declared).toBe(false)
    await expect(enTransaction(pool, client => relirePhotographieSimulationDansTransaction(client, variante.simulationId)))
      .rejects.toMatchObject({ code: 'VERSION_STALE' })

    const compteurs = async () => (await pool.query<{
      inputs: number
      simulations: number
      jobs: number
      receipts: number
    }>(
      `SELECT
         (SELECT count(*)::int FROM simulation_input) AS inputs,
         (SELECT count(*)::int FROM simulation) AS simulations,
         (SELECT count(*)::int FROM job) AS jobs,
         (SELECT count(*)::int FROM command_receipt WHERE actor_id = $1) AS receipts`,
      [monde.userId],
    )).rows[0]!
    const avantPanne = await compteurs()
    await pool.query(
      `CREATE FUNCTION panne_job_snp() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'panne fictive job SNP-02'; END; $$`,
    )
    await pool.query(
      'CREATE TRIGGER panne_job_snp BEFORE INSERT ON job FOR EACH ROW EXECUTE FUNCTION panne_job_snp()',
    )
    try {
      await expect(soumettreSimulationServeur(pool, soumission(monde, crypto.randomUUID()))).rejects.toThrow(/panne fictive job/)
      expect(await compteurs()).toEqual(avantPanne)
    } finally {
      await pool.query('DROP TRIGGER panne_job_snp ON job')
      await pool.query('DROP FUNCTION panne_job_snp()')
    }

    const avantRefus = await compteurs()
    await expect(soumettreSimulationServeur(pool, soumission(monde, crypto.randomUUID(), {
      commande: { ...soumission(monde, crypto.randomUUID()).commande, workOrderIds: [monde.otherOrderId] },
    }))).rejects.toMatchObject({ code: 'INVALID_CONTENT' })
    expect(await compteurs()).toEqual(avantRefus)

    const secondesVariantes = await soumettreSimulationServeur(pool, soumission(monde, crypto.randomUUID(), {
      commande: {
        ...soumission(monde, crypto.randomUUID()).commande,
        parentSimulationId: parent.simulationId,
        hypotheses: [{
          kind: 'overtime',
          label: 'Heures supplémentaires fictives',
          detail: 'Capacité simulée sans modification du calendrier',
          resourceId: monde.resourceId,
          startAt: new Date(REFERENCE.getTime() + 10 * 3_600_000).toISOString(),
          endAt: new Date(REFERENCE.getTime() + 12 * 3_600_000).toISOString(),
        }],
      },
    }))
    expect(secondesVariantes.businessFingerprint).toBe(variante.businessFingerprint)
    expect(secondesVariantes.parametersFingerprint).not.toBe(variante.parametersFingerprint)
    expect(secondesVariantes.revision).not.toBe(variante.revision)
    expect(secondesVariantes.photographie?.scenarioDiff?.baseBusinessFingerprint).toBe(secondesVariantes.businessFingerprint)
    expect(secondesVariantes.photographie?.scenarioDiff?.changes).toHaveLength(1)
    const engagements = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM plan_segment_active WHERE section_id = ANY($1::uuid[])',
      [[monde.sectionId, monde.otherSectionId]],
    )
    expect(engagements.rows[0]!.n).toBe(1)
  })

  it('accepte une variante effective puis détecte toute mutation pertinente', async () => {
    const monde = await creerMonde()
    const startAt = new Date(REFERENCE.getTime() + 3_600_000)
    const endAt = new Date(REFERENCE.getTime() + 7_200_000)
    const validUntil = new Date(REFERENCE.getTime() + HORIZON * 1000)
    await pool.query(
      `INSERT INTO calendar_exception (calendar_id, kind, start_at, end_at, label)
       VALUES ($1, 'maintenance', $2, $3, 'Panne effective SNP-02')`,
      [monde.calendarId, startAt, endAt],
    )
    await pool.query(
      `UPDATE work_order SET urgency_declared = TRUE, urgency_motive = 'Urgence effective SNP-02',
       urgency_author_id = $2, urgency_valid_until = $3, urgency_weight = 5 WHERE id = $1`,
      [monde.orderId, monde.userId, validUntil],
    )
    const variante = await soumettreSimulationServeur(pool, soumission(monde, crypto.randomUUID(), {
      commande: {
        ...soumission(monde, crypto.randomUUID()).commande,
        hypotheses: [
          {
            kind: 'breakdown',
            label: 'Panne effective SNP-02',
            detail: 'Condition déjà présente dans le référentiel',
            resourceId: monde.resourceId,
            startAt: startAt.toISOString(),
            endAt: endAt.toISOString(),
          },
          {
            kind: 'urgency',
            label: 'Urgence effective SNP-02',
            detail: 'Condition déjà présente dans le référentiel',
            workOrderId: monde.orderId,
            weight: 5,
            validUntil: validUntil.toISOString(),
          },
        ],
      },
    }))
    const relecture = await enTransaction(pool, client => relirePhotographieSimulationDansTransaction(client, variante.simulationId))
    expect(relecture.originale.inputId).toBe(variante.inputId)

    await pool.query('UPDATE work_order SET urgency_weight = 6 WHERE id = $1', [monde.orderId])
    await expect(enTransaction(pool, client => relirePhotographieSimulationDansTransaction(client, variante.simulationId)))
      .rejects.toMatchObject({ code: 'VERSION_STALE' })
  })

  it('explique une borne externe inconnue puis utilise sa date réelle sans substitution', async () => {
    const monde = await creerMonde()
    const operationId = monde.operationIds[3]!
    const boundId = crypto.randomUUID()
    await pool.query(
      `INSERT INTO operation_external_bound (
         id, operation_id, predecessor_operation_id, source, min_delay_seconds, completed_at
       ) VALUES ($1, $2, $3, 'EXPEDITION-FICTIVE', 600, NULL)`,
      [boundId, operationId, monde.otherOperationId],
    )
    const inconnu = await enTransaction(pool, client => construirePhotographieDansTransaction(client, construction(monde)))
    const operation = inconnu.input.operations.find(candidate => candidate.id === operationId)!
    expect(operation.predecessors).toHaveLength(2)
    expect(operation.earliestStart).toBe(REFERENCE.toISOString())
    expect(inconnu.input.diagnostics).toContainEqual(expect.objectContaining({
      code: 'PREDECESSOR_NOT_SCHEDULABLE',
      operationId,
    }))

    const completedAt = new Date(REFERENCE.getTime() + 3_600_000)
    await pool.query('UPDATE operation_external_bound SET completed_at = $2 WHERE id = $1', [boundId, completedAt])
    const connu = await enTransaction(pool, client => construirePhotographieDansTransaction(client, construction(monde)))
    const operationConnue = connu.input.operations.find(candidate => candidate.id === operationId)!
    expect(operationConnue.earliestStart).toBe(new Date(completedAt.getTime() + 600_000).toISOString())
    expect(connu.input.diagnostics.some(diagnostic => diagnostic.code === 'PREDECESSOR_NOT_SCHEDULABLE')).toBe(false)
    expect(connu.businessFingerprint).not.toBe(inconnu.businessFingerprint)
  })
})
