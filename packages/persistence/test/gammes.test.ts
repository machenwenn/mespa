import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool } from 'pg'

import type { EtapeGamme } from '@mespa/domain'
import { creerPool, enTransaction } from '../src/db.js'
import {
  creerGammePubliee,
  creerRevisionArticle,
  publierGammeDansTransaction,
} from '../src/gammes.js'
import {
  creerOF,
  diagnosticsOperationsNonEngageables,
  libererOF,
  lireProjectionOperations,
  saisirAvancementOperation,
  transitionOF,
} from '../src/of.js'
import { creerPoolEffectif, creerRessource, creerSection, creerSite } from '../src/referentiels.js'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)
const ORIGINE = new Date('2027-01-11T07:00:00Z')

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

afterAll(async () => {
  await pool?.end()
})

interface Monde {
  siteId: string
  sectionId: string
  slotId: string
  poolId: string
}

async function creerMonde(): Promise<Monde> {
  return enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`)
    const sectionId = await creerSection(client, site.id, 'ATELIER', 'Atelier fictif')
    const { slotId } = await creerRessource(client, sectionId, 'M-01', 'Slot principal')
    const poolId = await creerPoolEffectif(client, sectionId, 'EQUIPE')
    return { siteId: site.id, sectionId, slotId, poolId }
  })
}

function etape(
  code: string,
  position: number,
  rawTimeSeconds: number,
  monde: Monde,
  predecessors: EtapeGamme['predecessors'] = [],
): EtapeGamme {
  return {
    code,
    position,
    quantityReference: 1,
    quantityUnit: 'piece',
    rawTimeSeconds,
    rawTimeUnit: 'second',
    setupSeconds: 60,
    startupSeconds: 30,
    efficiencyRatio: 1,
    efficiencyUnit: 'ratio',
    interruptible: true,
    pauseRule: 'PAUSES_EXCLUES',
    setupKey: 'SERIE-A',
    slotIds: [monde.slotId],
    workforce: [{ poolId: monde.poolId, setup: 1, startup: 1, run: 0 }],
    predecessors,
  }
}

async function publier(monde: Monde, steps: EtapeGamme[], version = 1) {
  return creerGammePubliee(pool, {
    siteId: monde.siteId,
    articleCode: 'ARTICLE-FICTIF',
    unit: 'piece',
    revisionCode: `REV-${version}`,
    revisionVersion: version,
    routingCode: 'GAMME-FICTIVE',
    routingVersion: version,
    steps,
  })
}

async function liberer(monde: Monde, gamme: Awaited<ReturnType<typeof publier>>, quantity = 1, version = 1) {
  const of = await creerOF(pool, monde.sectionId, {
    quantity,
    unit: 'piece',
    articleRevisionId: gamme.articleRevisionId,
  })
  const input = {
    routingId: gamme.routingId,
    gammeRevision: `REV-${version}`,
    gammeVersion: version,
    quantite: quantity,
    unite: 'piece',
    versionCalcul: '1',
  }
  const result = await libererOF(pool, of.id, input, { at: ORIGINE })
  return { of, input, result }
}

avecBase('GAM-02 · publication et libération transactionnelle', () => {
  it('refuse les gammes invalides ou étrangères et rend la publication immuable', async () => {
    const monde = await creerMonde()
    const autre = await creerMonde()
    const cycle = [
      etape('A', 1, 3_600, monde, [{ code: 'B', delaySeconds: 0, delayUnit: 'second' }]),
      etape('B', 2, 3_600, monde, [{ code: 'A', delaySeconds: 0, delayUnit: 'second' }]),
    ]
    await expect(publier(monde, cycle)).rejects.toThrow(/gamme invalide/)
    await expect(publier(monde, [{ ...etape('A', 1, 3_600, monde), quantityUnit: 'kg' }])).rejects.toThrow(/gamme invalide/)
    await expect(publier(monde, [{ ...etape('A', 1, 3_600, monde), slotIds: [autre.slotId] }])).rejects.toThrow(/étranger/)

    const gamme = await publier(monde, [etape('A', 1, 3_600, monde)])
    await expect(pool.query(
      'UPDATE routing_step SET raw_time_seconds = 7200 WHERE routing_id = $1',
      [gamme.routingId],
    )).rejects.toThrow(/immuable/)
    await expect(enTransaction(pool, async client => {
      const revisionId = await creerRevisionArticle(client, gamme.articleId, 'REV-DIRECTE', 2)
      const routing = await client.query<{ id: string }>(
        `INSERT INTO routing (article_revision_id, code, version) VALUES ($1, 'DIRECTE', 2) RETURNING id`,
        [revisionId],
      )
      await client.query(`UPDATE article_revision SET status = 'PUBLISHED' WHERE id = $1`, [revisionId])
      await client.query(`UPDATE routing SET status = 'PUBLISHED', published_at = now() WHERE id = $1`, [routing.rows[0]!.id])
    })).rejects.toThrow(/gamme vide/)
    await expect(enTransaction(pool, async client => {
      const revisionId = await creerRevisionArticle(client, gamme.articleId, 'REV-INVALIDE', 9, {
        validFrom: new Date('2027-01-12T00:00:00Z'),
        validTo: new Date('2027-01-11T00:00:00Z'),
      })
      return revisionId
    })).rejects.toThrow(/valid_to|check/i)
  })

  it('annule tout après une panne entre les étapes 2 et 3 puis permet une reprise complète', async () => {
    const monde = await creerMonde()
    const gamme = await publier(monde, [
      etape('OP-10', 1, 7_200, monde),
      etape('OP-20', 2, 18_000, monde, [{ code: 'OP-10', delaySeconds: 0, delayUnit: 'second' }]),
      etape('OP-30', 3, 3_600, monde, [{ code: 'OP-20', delaySeconds: 0, delayUnit: 'second' }]),
    ])
    const of = await creerOF(pool, monde.sectionId, { quantity: 1, unit: 'piece', articleRevisionId: gamme.articleRevisionId })
    const input = {
      routingId: gamme.routingId,
      gammeRevision: 'REV-1',
      gammeVersion: 1,
      quantite: 1,
      unite: 'piece',
      versionCalcul: '1',
    }
    await pool.query(
      `CREATE FUNCTION panne_mes018() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'panne fictive MES-018'; END; $$`,
    )
    await pool.query(
      `CREATE TRIGGER panne_mes018 BEFORE INSERT ON work_order_operation
       FOR EACH ROW WHEN (NEW.code = 'OP-30') EXECUTE FUNCTION panne_mes018()`,
    )
    try {
      await expect(libererOF(pool, of.id, input, { at: ORIGINE })).rejects.toThrow(/panne fictive/)
      const apresPanne = await pool.query(
        `SELECT w.state,
          (SELECT count(*)::int FROM work_order_snapshot s WHERE s.work_order_id = w.id) AS snapshots,
          (SELECT count(*)::int FROM operation_identity i WHERE i.work_order_id = w.id) AS operations
         FROM work_order w WHERE w.id = $1`,
        [of.id],
      )
      expect(apresPanne.rows[0]).toEqual({ state: 'DRAFT', snapshots: 0, operations: 0 })
    } finally {
      await pool.query('DROP TRIGGER panne_mes018 ON work_order_operation')
      await pool.query('DROP FUNCTION panne_mes018()')
    }

    const reprise = await libererOF(pool, of.id, input, { at: ORIGINE })
    expect(reprise.operationIds).toHaveLength(3)
    await expect(pool.query(
      'DELETE FROM work_order_operation_slot WHERE operation_id = $1',
      [reprise.operationIds[0]],
    )).rejects.toThrow(/immuable/)
    await expect(pool.query(
      'UPDATE operation_identity SET section_id = $2 WHERE id = $1',
      [reprise.operationIds[0], monde.sectionId],
    )).rejects.toThrow(/immuable/)
    await expect(pool.query(
      'UPDATE work_order_snapshot SET version_calcul = $2 WHERE work_order_id = $1',
      [of.id, '2'],
    )).rejects.toThrow(/immuable/)
  })

  it('refuse une gamme absente sans créer de segment et expose le diagnostic', async () => {
    const monde = await creerMonde()
    const of = await creerOF(pool, monde.sectionId, { quantity: 1, unit: 'piece' })
    await expect(libererOF(pool, of.id, {
      routingId: crypto.randomUUID(),
      gammeRevision: 'ABSENTE',
      gammeVersion: 1,
      quantite: 1,
      unite: 'piece',
      versionCalcul: '1',
    }, { at: ORIGINE })).rejects.toThrow(/introuvable/)
    const diagnostics = await enTransaction(pool, client => diagnosticsOperationsNonEngageables(client, [], [of.id]))
    expect(diagnostics).toEqual([expect.objectContaining({ code: 'GAMME_ABSENTE', orderId: of.id })])
    const segments = await pool.query('SELECT count(*)::int AS count FROM plan_segment_active WHERE section_id = $1', [monde.sectionId])
    expect(segments.rows[0]!.count).toBe(0)
  })

  it('conserve l’ancien OF après une deuxième révision et relie avancement et prédécesseurs terminés', async () => {
    const monde = await creerMonde()
    const premiere = await publier(monde, [
      etape('A', 1, 3_600, monde),
      etape('B', 2, 3_600, monde),
      etape('C', 3, 3_600, monde, [
        { code: 'A', delaySeconds: 7_200, delayUnit: 'second' },
        { code: 'B', delaySeconds: 900, delayUnit: 'second' },
      ]),
    ])
    const ancien = await liberer(monde, premiere)
    const operations = await pool.query<{ operation_id: string; code: string; duration_seconds: number }>(
      'SELECT operation_id, code, duration_seconds FROM work_order_operation WHERE work_order_id = $1 ORDER BY position',
      [ancien.of.id],
    )
    const ids = new Map(operations.rows.map(operation => [operation.code, operation.operation_id]))
    await pool.query(
      `UPDATE work_order_operation_state SET state = 'COMPLETED', remaining_seconds = 0,
       started_at = $2, completed_at = $3, updated_at = $3 WHERE operation_id = $1`,
      [ids.get('A'), new Date(ORIGINE.getTime() + 9 * 3_600_000), new Date(ORIGINE.getTime() + 10 * 3_600_000)],
    )
    await pool.query(
      `UPDATE work_order_operation_state SET state = 'COMPLETED', remaining_seconds = 0,
       started_at = $2, completed_at = $3, updated_at = $3 WHERE operation_id = $1`,
      [ids.get('B'), new Date(ORIGINE.getTime() + 10 * 3_600_000), new Date(ORIGINE.getTime() + 11 * 3_600_000)],
    )
    await expect(saisirAvancementOperation(pool, ids.get('A')!, {
      quantityConforme: 1,
      at: new Date(ORIGINE.getTime() + 11 * 3_600_000),
      motive: 'Réouverture indue refusée',
    })).rejects.toThrow(/terminée/)
    await saisirAvancementOperation(pool, ids.get('C')!, {
      quantityConforme: 0,
      resteAFaire: 1_800,
      at: new Date(ORIGINE.getTime() + 11 * 3_600_000),
      motive: 'Avancement fictif contrôlé',
    })
    const projection = await enTransaction(pool, client => lireProjectionOperations(client, monde.sectionId))
    const successeur = projection.operations.find(operation => operation.code === 'C')!
    expect(successeur.remainingSeconds).toBe(1_800)
    expect(successeur.predecessors.map(predecessor => predecessor.completedAt?.toISOString())).toEqual([
      new Date(ORIGINE.getTime() + 10 * 3_600_000).toISOString(),
      new Date(ORIGINE.getTime() + 11 * 3_600_000).toISOString(),
    ])
    expect(successeur.workforcePhases).toEqual([{ poolId: monde.poolId, setup: 1, startup: 1, run: 0 }])

    const deuxieme = await enTransaction(pool, async client => {
      const revisionId = await creerRevisionArticle(client, premiere.articleId, 'REV-2', 2)
      return publierGammeDansTransaction(client, revisionId, {
        code: 'GAMME-FICTIVE',
        version: 2,
        steps: [etape('A', 1, 7_200, monde)],
      })
    })
    const nouveau = await liberer(monde, deuxieme, 1, 2)
    expect(nouveau.result.operationIds[0]).not.toBe(ids.get('A'))
    const ancienApres = await pool.query<{ duration_seconds: number }>(
      'SELECT duration_seconds FROM work_order_operation WHERE operation_id = $1',
      [ids.get('A')],
    )
    expect(ancienApres.rows[0]!.duration_seconds).toBe(3_690)
    const repetition = await libererOF(pool, ancien.of.id, ancien.input, { at: ORIGINE })
    expect(repetition.operationIds).toEqual(ancien.result.operationIds)
    expect(nouveau.result.operationIds).toHaveLength(1)

    await transitionOF(pool, ancien.of.id, 'IN_PROGRESS')
    await transitionOF(pool, ancien.of.id, 'COMPLETED')
    const actifs = await enTransaction(pool, client => lireProjectionOperations(client, monde.sectionId))
    const historique = await enTransaction(pool, client => lireProjectionOperations(client, monde.sectionId, { includeCompleted: true }))
    expect(actifs.orders.some(order => order.id === ancien.of.id)).toBe(false)
    expect(historique.operations.filter(operation => operation.orderId === ancien.of.id).map(operation => operation.operationId))
      .toEqual(ancien.result.operationIds)
  })

  it('autorise le même numéro actif sur deux sites mais refuse son doublon sur un site', async () => {
    const premier = await creerMonde()
    const second = await creerMonde()
    const ref = { source: 'ERP-FICTIF', number: 'OF-PARTAGE', observedAt: ORIGINE }
    await creerOF(pool, premier.sectionId, { quantity: 1, unit: 'piece', ref })
    await creerOF(pool, second.sectionId, { quantity: 1, unit: 'piece', ref })
    await expect(creerOF(pool, premier.sectionId, { quantity: 1, unit: 'piece', ref })).rejects.toThrow(/duplicate key/i)
  })
})
