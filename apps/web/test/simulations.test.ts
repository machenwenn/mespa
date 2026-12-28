import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Pool } from 'pg'
import { NextRequest } from 'next/server'

import { SimulationAccepted, validerSimulationInputCourante } from '@mespa/contracts'
import {
  creerGammePubliee,
  creerOF,
  creerPool,
  creerRessource,
  creerSection,
  creerSite,
  enTransaction,
  libererOF,
  lireEntreeSimulation,
} from '@mespa/persistence'

import { POST as creerSimulation } from '../app/api/v1/simulations/route'
import { POST as previsualiserSimulation } from '../app/api/v1/simulations/[id]/preview/route'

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
      headers: {
        'content-type': 'application/json',
        'x-mespa-user': userId,
        'idempotency-key': crypto.randomUUID(),
      },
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
       ) VALUES ($1, 'PROFIL-HTTP', 1, '[]', $2, 0, 0) RETURNING id`,
      [sectionId, JSON.stringify({ levels: [{ name: 'weightedTardiness', weight: 1 }] })],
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
  return { ...base, orderId: order.id, operationId: release.operationIds[0]! }
}

function requeteCreation(monde: MondeHttp, cle: string, label = 'Simulation HTTP') {
  return new NextRequest('http://mespa.invalid/api/v1/simulations', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-mespa-user': monde.userId,
      'idempotency-key': cle,
    },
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
    const response = await creerSimulation(requeteCreation(monde, cle))
    expect(response.status).toBe(202)
    const accepted = SimulationAccepted.parse(await response.json())
    const entree = await enTransaction(pool, client => lireEntreeSimulation(client, accepted.inputId!))
    const input = validerSimulationInputCourante(entree?.payload)
    expect(input.operations.map(operation => operation.id)).toEqual([monde.operationId])
    expect(input.operations[0]!.calculatedRemainingSeconds).toBe(3600)
    expect(input.workOrders[0]!.id).toBe(monde.orderId)

    const rejeu = await creerSimulation(requeteCreation(monde, cle))
    expect(rejeu.status).toBe(202)
    expect(await rejeu.json()).toEqual(accepted)
    const conflit = await creerSimulation(requeteCreation(monde, cle, 'Contenu différent'))
    expect(conflit.status).toBe(409)

    const preview = await previsualiserSimulation(new NextRequest(`http://mespa.invalid/api/v1/simulations/${accepted.simulationId}/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-mespa-user': monde.userId },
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
