import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Pool } from 'pg'
import { NextRequest } from 'next/server'

import type { EtapeGamme } from '@mespa/domain'
import { DEFAULT_OBJECTIVE_LEVELS, DEFAULT_PRIORITY_CRITERIA, PlanProjection } from '@mespa/contracts'
import {
  creerCalendrier,
  creerGammePubliee,
  creerOF,
  creerPool,
  creerRessource,
  creerSection,
  creerSite,
  deplacerOperation,
  enTransaction,
  engagerVersionInitiale,
  libererOF,
  saisirAvancementOperation,
  transitionOF,
} from '@mespa/persistence'

import { construireContexteAvecPool } from '../lib/contexte'
import { GET as lirePlan } from '../app/api/v1/sections/[id]/plan/route'
import { headersSession } from './session-helper'

vi.mock('../lib/db', () => ({ getPool: () => pool }))

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)
const ORIGINE_MS = Date.UTC(2027, 0, 11, 7, 0, 0)

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

afterAll(async () => {
  await pool?.end()
})

function etape(code: string, position: number, rawTimeSeconds: number, slotId: string, predecessors: string[] = []): EtapeGamme {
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
    slotIds: [slotId],
    workforce: [],
    predecessors: predecessors.map(codePredecesseur => ({
      code: codePredecesseur,
      delaySeconds: 0,
      delayUnit: 'second',
    })),
  }
}

avecBase('GAM-02 · opérations réelles dans la projection web', () => {
  it('restitue quatre UUID stables, trois liens et 39 600 s avec les vrais slots et calendriers', async () => {
    const { siteId, sectionId, slotId, slotSansCalendrierId, userId } = await enTransaction(pool, async client => {
      const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`)
      const sectionId = await creerSection(client, site.id, 'ATELIER-GAM-02', 'Atelier GAM-02')
      await client.query(
        `INSERT INTO scheduling_profile (
           section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
         ) VALUES ($1, 'PROFIL-GAM-02', 1, $2, $3, 0, 1)`,
        [sectionId, JSON.stringify(DEFAULT_PRIORITY_CRITERIA), JSON.stringify({ levels: DEFAULT_OBJECTIVE_LEVELS })],
      )
      const { slotId } = await creerRessource(client, sectionId, 'M-GAM-02', 'Slot principal')
      const { slotId: slotSansCalendrierId } = await creerRessource(client, sectionId, 'M-SANS-CAL', 'Slot sans calendrier')
      const calendarId = await creerCalendrier(client, site.id, 'Calendrier GAM-02', [])
      const cycle = await client.query<{ id: string }>(
        `INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, 'Semaine') RETURNING id`,
        [calendarId],
      )
      const resource = await client.query<{ resource_id: string }>(
        'SELECT resource_id FROM resource_slot WHERE id = $1',
        [slotId],
      )
      const resourceId = resource.rows[0]!.resource_id
      await client.query(
        `INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local)
         VALUES ($1, $2, '08:00', '18:00')`,
        [cycle.rows[0]!.id, [1, 2, 3, 4, 5]],
      )
      await client.query(
        `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [calendarId, resourceId, cycle.rows[0]!.id, new Date(ORIGINE_MS - 3_600_000), new Date(ORIGINE_MS + 25 * 3_600_000)],
      )
      const user = await client.query<{ id: string }>(
        `INSERT INTO mespa_user (email, display_name, password_hash)
         VALUES ($1, 'Ordonnanceur GAM-02', 'hash-fictif') RETURNING id`,
        [`gam-${crypto.randomUUID()}@example.invalid`],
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
      return { siteId: site.id, sectionId, slotId, slotSansCalendrierId, userId }
    })
    const steps = [
      etape('OP-10', 1, 7_200, slotId),
      etape('OP-20', 2, 18_000, slotId, ['OP-10']),
      etape('OP-30', 3, 3_600, slotId, ['OP-20']),
      etape('OP-40', 4, 10_800, slotId, ['OP-30']),
    ]
    const gamme = await creerGammePubliee(pool, {
      siteId,
      articleCode: 'ARTICLE-GAM-02',
      unit: 'piece',
      revisionCode: 'REV-A',
      revisionVersion: 1,
      routingCode: 'GAM-02',
      routingVersion: 1,
      steps,
    })
    const of = await creerOF(pool, sectionId, { quantity: 1, unit: 'piece', articleRevisionId: gamme.articleRevisionId })
    const release = {
      routingId: gamme.routingId,
      gammeRevision: 'REV-A',
      gammeVersion: 1,
      quantite: 1,
      unite: 'piece',
      versionCalcul: '1',
    }
    const liberation = await libererOF(pool, of.id, release, { at: new Date(ORIGINE_MS) })
    const repetition = await libererOF(pool, of.id, release, { at: new Date(ORIGINE_MS) })

    expect(liberation.rejoue).toBe(false)
    expect(repetition).toEqual({ operationIds: liberation.operationIds, rejoue: true })
    expect(new Set(liberation.operationIds).size).toBe(4)
    expect(liberation.operationIds.includes(of.id)).toBe(false)
    const liens = await pool.query(
      `SELECT count(*)::int AS count FROM work_order_operation_predecessor link
       JOIN work_order_operation o ON o.operation_id = link.operation_id WHERE o.work_order_id = $1`,
      [of.id],
    )
    expect(liens.rows[0]!.count).toBe(3)

    const projection = await construireContexteAvecPool(pool, sectionId, ORIGINE_MS, 24 * 3_600)
    expect(projection?.contexte.operations.map(operation => operation.id)).toEqual(liberation.operationIds)
    expect(projection?.contexte.operations.reduce((total, operation) => total + operation.durationSeconds, 0)).toBe(39_600)
    expect(projection?.contexte.operations.every(operation => operation.orderId === of.id)).toBe(true)
    expect(projection?.contexte.operations.every(operation => operation.slotIds.includes(slotId))).toBe(true)
    expect(projection?.contexte.operations.flatMap(operation => operation.predecessors ?? [])).toHaveLength(3)
    expect(projection?.projection.diagnostics).toEqual([])
    expect(projection?.contexte.slots.find(slot => slot.id === slotId)?.windows).toEqual([{ start: 0, end: 36_000 }])
    expect(projection?.contexte.slots.find(slot => slot.id === slotSansCalendrierId)?.windows).toEqual([])

    const response = await lirePlan(
      new NextRequest(`http://mespa.invalid/api/v1/sections/${sectionId}/plan`, {
        headers: await headersSession(pool, userId),
      }),
      { params: Promise.resolve({ id: sectionId }) },
    )
    expect(response.status).toBe(200)
    const payload = PlanProjection.parse(await response.json())
    expect(payload.version).toBe(0)
    expect(payload.segments).toEqual([])
    expect(payload.operations.map(operation => operation.operationId)).toEqual(liberation.operationIds)
    expect(payload.operations.every(operation => operation.slotIds.includes(slotId))).toBe(true)
    expect(payload.unplaced).toHaveLength(4)
    expect(payload.diagnostics).toEqual([])
    expect(payload.totalRemainingSeconds).toBe(39_600)

    const contexteMobile = await construireContexteAvecPool(pool, sectionId, ORIGINE_MS, 24 * 3_600)
    await engagerVersionInitiale(pool, {
      sectionId,
      acteurId: userId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      motif: 'Engagement initial GAM-02 partiel',
      segments: [{
        operationId: liberation.operationIds[0]!,
        slotId,
        startAt: new Date(ORIGINE_MS),
        endAt: new Date(ORIGINE_MS + 7_200_000),
      }],
      contexte: contexteMobile!.contexte,
    })
    const contexteDeplacement = await construireContexteAvecPool(pool, sectionId, ORIGINE_MS, 24 * 3_600)
    const deplacement = await deplacerOperation(pool, {
      sectionId,
      acteurId: userId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      motif: 'Translation stricte GAM-02',
      operationId: liberation.operationIds[0]!,
      nouveauDebut: new Date(ORIGINE_MS + 3_600_000),
      versionAttendue: 1,
      verrou: null,
      contexte: contexteDeplacement!.contexte,
    })
    expect(deplacement.version).toBe(2)
    expect(deplacement.segments).toHaveLength(1)
    expect(deplacement.segments[0]).toMatchObject({
      operationId: liberation.operationIds[0],
      slotId,
      startAt: new Date(ORIGINE_MS + 3_600_000).toISOString(),
      endAt: new Date(ORIGINE_MS + 10_800_000).toISOString(),
    })
    expect(contexteDeplacement?.contexte.operations.filter(operation => !contexteDeplacement.segmentsActifs.some(segment => segment.operationId === operation.id)))
      .toHaveLength(3)
    await saisirAvancementOperation(pool, liberation.operationIds[0]!, {
      quantityConforme: 0,
      resteAFaire: 7_200,
      at: new Date(ORIGINE_MS + 3_600_000),
      motive: 'Encours fictif protégé PRI-02',
    })
    const contexteEncours = await construireContexteAvecPool(pool, sectionId, ORIGINE_MS, 24 * 3_600)
    await expect(deplacerOperation(pool, {
      sectionId,
      acteurId: userId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      motif: 'Translation interdite sur encours PRI-02',
      operationId: liberation.operationIds[0]!,
      nouveauDebut: new Date(ORIGINE_MS + 7_200_000),
      versionAttendue: 2,
      verrou: null,
      contexte: contexteEncours!.contexte,
    })).rejects.toMatchObject({
      code: 'CONFLICT',
      violations: expect.arrayContaining([expect.objectContaining({ code: 'LOCK_CONFLICT' })]),
    })
    const segmentConserve = await pool.query<{ start_at: Date }>(
      'SELECT start_at FROM plan_segment_active WHERE section_id = $1 AND operation_id = $2',
      [sectionId, liberation.operationIds[0]!],
    )
    expect(segmentConserve.rows[0]!.start_at).toEqual(new Date(ORIGINE_MS + 3_600_000))
  })

  it('expose la borne à 12 h des prédécesseurs terminés et conserve l’historique des OF terminés', async () => {
    const { siteId, sectionId, slotId } = await enTransaction(pool, async client => {
      const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`)
      const sectionId = await creerSection(client, site.id, 'ATELIER-BORNES', 'Atelier des bornes')
      const { slotId } = await creerRessource(client, sectionId, 'M-BORNES', 'Slot des bornes')
      return { siteId: site.id, sectionId, slotId }
    })
    const successeur = etape('C', 3, 3_600, slotId)
    successeur.predecessors = [
      { code: 'A', delaySeconds: 7_200, delayUnit: 'second' },
      { code: 'B', delaySeconds: 900, delayUnit: 'second' },
    ]
    const gamme = await creerGammePubliee(pool, {
      siteId,
      articleCode: 'ARTICLE-BORNES',
      unit: 'piece',
      revisionCode: 'REV-BORNES',
      revisionVersion: 1,
      routingCode: 'GAMME-BORNES',
      routingVersion: 1,
      steps: [etape('A', 1, 3_600, slotId), etape('B', 2, 3_600, slotId), successeur],
    })
    const of = await creerOF(pool, sectionId, { quantity: 1, unit: 'piece', articleRevisionId: gamme.articleRevisionId })
    const liberation = await libererOF(pool, of.id, {
      routingId: gamme.routingId,
      gammeRevision: 'REV-BORNES',
      gammeVersion: 1,
      quantite: 1,
      unite: 'piece',
      versionCalcul: '1',
    }, { at: new Date(ORIGINE_MS) })
    const operations = await pool.query<{ operation_id: string; code: string }>(
      'SELECT operation_id, code FROM work_order_operation WHERE work_order_id = $1',
      [of.id],
    )
    const ids = new Map(operations.rows.map(operation => [operation.code, operation.operation_id]))
    for (const [code, finHeures] of [['A', 10], ['B', 11]] as const) {
      await pool.query(
        `UPDATE work_order_operation_state SET state = 'COMPLETED', remaining_seconds = 0,
         started_at = $2, completed_at = $3, updated_at = $3 WHERE operation_id = $1`,
        [ids.get(code), new Date(ORIGINE_MS + (finHeures - 1) * 3_600_000), new Date(ORIGINE_MS + finHeures * 3_600_000)],
      )
    }

    const contexte = await construireContexteAvecPool(pool, sectionId, ORIGINE_MS, 24 * 3_600)
    expect(contexte?.contexte.operations.map(operation => operation.id)).toEqual([ids.get('C')])
    const projectionSuccesseur = contexte!.contexte.operations[0]!
    expect(projectionSuccesseur.earliestStartSeconds).toBe(43_200)
    expect(projectionSuccesseur.predecessors).toEqual([
      { id: ids.get('A'), minDelaySeconds: 7_200, completedEndSeconds: 36_000 },
      { id: ids.get('B'), minDelaySeconds: 900, completedEndSeconds: 39_600 },
    ])

    await transitionOF(pool, of.id, 'IN_PROGRESS')
    await transitionOF(pool, of.id, 'COMPLETED')
    const actif = await construireContexteAvecPool(pool, sectionId, ORIGINE_MS, 24 * 3_600)
    const historique = await construireContexteAvecPool(pool, sectionId, ORIGINE_MS, 24 * 3_600, { includeCompleted: true })
    expect(actif?.contexte.operations).toEqual([])
    expect(historique?.contexte.operations.map(operation => operation.id)).toEqual(liberation.operationIds)
  })
})
