import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool, PoolClient } from 'pg'

import {
  creerPool,
  creerPoolEffectif,
  creerSection,
  creerSite,
  enTransaction,
  verrouillerPerimetreSections,
} from '../src/index.js'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

beforeEach(async () => {
  if (!URL) return
  await pool.query('TRUNCATE simulation_input CASCADE')
  await pool.query('DELETE FROM plan_segment_active')
  await pool.query('DELETE FROM plan_change')
  await pool.query('DELETE FROM plan_segment')
  await pool.query('DELETE FROM manual_lock')
  await pool.query('DELETE FROM plan_restore_preview')
  await pool.query('DELETE FROM plan_version')
  await pool.query('DELETE FROM command_receipt')
  await pool.query('DELETE FROM outbox_message')
})

afterAll(async () => {
  await pool?.end()
})

async function creerSectionAvecVersion(client: PoolClient, siteId: string, code: string, versions: number[]): Promise<{ sectionId: string; versionIds: string[] }> {
  const sectionId = await creerSection(client, siteId, code, code)
  const versionIds: string[] = []
  for (const version of versions) {
    const row = await client.query<{ id: string }>(
      `INSERT INTO plan_version (section_id, version, source, motive)
       VALUES ($1, $2, 'manual', 'Fixture ENG-02') RETURNING id`,
      [sectionId, version],
    )
    versionIds.push(row.rows[0]!.id)
  }
  return { sectionId, versionIds }
}

avecBase('ENG-02 · protocole de verrouillage partagé', () => {
  it('verrouille sections, groupe partagé et dernières versions sur le même client', async () => {
    await enTransaction(pool, async client => {
      const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'UTC')
      const first = await creerSectionAvecVersion(client, site.id, 'ENG-A', [1, 2])
      const second = await creerSectionAvecVersion(client, site.id, 'ENG-B', [1])
      const poolId = await creerPoolEffectif(client, first.sectionId, 'EQUIPE-PARTAGEE-ENG')
      await client.query('INSERT INTO workforce_pool_section (pool_id, section_id) VALUES ($1, $2)', [poolId, second.sectionId])
      const versions = await verrouillerPerimetreSections(client, [second.sectionId, first.sectionId])
      expect(versions.get(first.sectionId)).toEqual({ id: first.versionIds[1], version: 2 })
      expect(versions.get(second.sectionId)).toEqual({ id: second.versionIds[0], version: 1 })
      const locks = await client.query<{ relname: string }>(
        `SELECT DISTINCT c.relname
         FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
         WHERE l.pid = pg_backend_pid() AND l.granted
           AND c.relname IN ('section', 'workforce_pool', 'plan_version')`,
      )
      expect(locks.rows.map(row => row.relname).sort()).toEqual(['plan_version', 'section', 'workforce_pool'])
      throw new Error('rollback-eng-02')
    }).catch(error => {
      expect((error as Error).message).toBe('rollback-eng-02')
    })
  })
})

avecBase('ENG-02 · compatibilité additive de la migration 0012', () => {
  it('relit un ancien jeton sans le rendre engageable et conserve les nouveaux champs nuls', async () => {
    const ids = await enTransaction(pool, async client => {
      const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'UTC')
      const { sectionId, versionIds } = await creerSectionAvecVersion(client, site.id, 'ENG-LEGACY', [1])
      const input = await client.query<{ id: string }>(
        `INSERT INTO simulation_input (fingerprint, payload, snapshot_version)
         VALUES ($1, '{}', 1) RETURNING id`,
        [crypto.randomUUID()],
      )
      const simulation = await client.query<{ id: string }>(
        `INSERT INTO simulation (section_id, input_id, label)
         VALUES ($1, $2, 'Ancien jeton ENG-02') RETURNING id`,
        [sectionId, input.rows[0]!.id],
      )
      const token = crypto.randomUUID()
      await client.query(
        `INSERT INTO simulation_preview (
           simulation_id, token, work_order_ids, plan_version_id, plan_version_number, input_fingerprint, summary
         ) VALUES ($1, $2, '[]', $3, 1, $4, '{}')`,
        [simulation.rows[0]!.id, token, versionIds[0], crypto.randomUUID()],
      )
      return { simulationId: simulation.rows[0]!.id, token }
    })
    const row = await pool.query<{
      actor_id: string | null
      result_id: string | null
      expires_at: Date | null
      summary_fingerprint: string | null
      invalidated_at: Date | null
    }>(
      `SELECT actor_id, result_id, expires_at, summary_fingerprint, invalidated_at
       FROM simulation_preview WHERE simulation_id = $1 AND token = $2`,
      [ids.simulationId, ids.token],
    )
    expect(row.rows[0]).toEqual({
      actor_id: null,
      result_id: null,
      expires_at: null,
      summary_fingerprint: null,
      invalidated_at: null,
    })
  })
})
