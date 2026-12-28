import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool, PoolClient } from 'pg'

import {
  creerPool,
  creerPoolEffectif,
  creerSection,
  creerSite,
  declarerEffectif,
  enTransaction,
  lireCalendriers,
  lireEffectifs,
  lirePools,
  type SectionRow,
} from '../src/index.js'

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

async function section(client: PoolClient, code: string): Promise<SectionRow> {
  const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'UTC')
  const id = await creerSection(client, site.id, code, code)
  return { id, code, site_id: site.id, timezone: 'UTC' }
}

avecBase('HUM-02 · capacités PostgreSQL et calendriers du personnel', () => {
  it('refuse les effectifs invalides et les chevauchements, y compris en écriture concurrente', async () => {
    await enTransaction(pool, async client => {
      const sectionRow = await section(client, 'HUM-CONTRAINTES')
      const poolId = await creerPoolEffectif(client, sectionRow.id, 'EQUIPE')
      const start = new Date('2027-01-11T06:00:00Z')
      await declarerEffectif(client, poolId, [
        { startAt: start, endAt: new Date('2027-01-11T07:00:00Z'), headcount: 8 },
        { startAt: new Date('2027-01-11T07:00:00Z'), endAt: new Date('2027-01-11T08:00:00Z'), headcount: 5 },
        { startAt: new Date('2027-01-11T08:00:00Z'), endAt: new Date('2027-01-11T09:00:00Z'), headcount: 2 },
      ])
      expect((await lireEffectifs(client, poolId)).map(window => window.headcount)).toEqual([8, 5, 2])
      await expect(declarerEffectif(client, poolId, [{
        startAt: new Date('2027-01-11T06:30:00Z'),
        endAt: new Date('2027-01-11T07:30:00Z'),
        headcount: 1,
      }])).rejects.toThrow('chevauchement')
      await expect(declarerEffectif(client, poolId, [{
        startAt: new Date('2027-01-11T10:00:00Z'),
        endAt: new Date('2027-01-11T11:00:00Z'),
        headcount: 1.5,
      }])).rejects.toThrow('invalide')
      await expect(declarerEffectif(client, poolId, [{
        startAt: new Date('2027-01-11T10:00:00Z'),
        endAt: new Date('2027-01-11T11:00:00Z'),
        headcount: -1,
      }])).rejects.toThrow('invalide')
      await expect(client.query(
        'INSERT INTO staffing_window (pool_id, start_at, end_at, headcount) VALUES ($1, $2, $3, 1)',
        [poolId, new Date('2027-01-11T06:30:00Z'), new Date('2027-01-11T07:30:00Z')],
      )).rejects.toMatchObject({ code: '23P01' })
    })
  })

  it('résout un groupe partagé, une nuit, une exception et un zéro sans fuite de périmètre', async () => {
    await enTransaction(pool, async client => {
      const owner = await section(client, 'HUM-A')
      const authorized = await section(client, 'HUM-B')
      const unauthorized = await section(client, 'HUM-C')
      await client.query('UPDATE section SET site_id = $1 WHERE id = ANY($2::uuid[])', [owner.site_id, [authorized.id, unauthorized.id]])
      const poolId = await creerPoolEffectif(client, owner.id, 'EQUIPE-PARTAGEE')
      await client.query('INSERT INTO workforce_pool_section (pool_id, section_id) VALUES ($1, $2)', [poolId, authorized.id])
      await declarerEffectif(client, poolId, [
        { startAt: new Date('2027-01-11T22:00:00Z'), endAt: new Date('2027-01-12T06:00:00Z'), headcount: 2 },
        { startAt: new Date('2027-01-12T06:00:00Z'), endAt: new Date('2027-01-12T14:00:00Z'), headcount: 0 },
      ])
      const calendar = await client.query<{ id: string }>(
        'INSERT INTO calendar (site_id, label) VALUES ($1, $2) RETURNING id',
        [owner.site_id, 'Calendrier personnel HUM-02'],
      )
      const calendarId = calendar.rows[0]!.id
      const cycle = await client.query<{ id: string }>(
        'INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, $2) RETURNING id',
        [calendarId, 'Nuit et journée'],
      )
      const cycleId = cycle.rows[0]!.id
      await client.query(
        `INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local)
         VALUES ($1, $2, '22:00', '06:00'), ($1, $2, '06:00', '14:00')`,
        [cycleId, [1, 2, 3, 4, 5, 6, 7]],
      )
      await client.query(
        `INSERT INTO calendar_assignment (calendar_id, pool_id, cycle_id, from_at, to_at)
         VALUES ($1, $2, $3, '2027-01-11T00:00:00Z', '2027-01-13T00:00:00Z')`,
        [calendarId, poolId, cycleId],
      )
      await client.query(
        `INSERT INTO calendar_exception (calendar_id, kind, start_at, end_at, label)
         VALUES ($1, 'closure', '2027-01-12T02:00:00Z', '2027-01-12T03:00:00Z', 'Pause fictive')`,
        [calendarId],
      )
      const referenceMs = Date.parse('2027-01-11T00:00:00Z')
      const horizonSeconds = 38 * 3600
      const { calendars } = await lireCalendriers(client, authorized, [], referenceMs, horizonSeconds)
      const pools = await lirePools(client, authorized, calendars, referenceMs, horizonSeconds)
      expect(pools).toHaveLength(1)
      expect(pools[0]!.windows).toEqual([
        { from: '2027-01-11T22:00:00.000Z', to: '2027-01-12T02:00:00.000Z', headcount: 2 },
        { from: '2027-01-12T03:00:00.000Z', to: '2027-01-12T06:00:00.000Z', headcount: 2 },
        { from: '2027-01-12T06:00:00.000Z', to: '2027-01-12T14:00:00.000Z', headcount: 0 },
      ])
      const hiddenCalendars = await lireCalendriers(client, unauthorized, [], referenceMs, horizonSeconds)
      expect(await lirePools(client, unauthorized, hiddenCalendars.calendars, referenceMs, horizonSeconds)).toEqual([])

      await client.query(
        `INSERT INTO calendar_assignment (calendar_id, pool_id, cycle_id, from_at, to_at)
         VALUES ($1, $2, $3, '2027-01-12T00:00:00Z', '2027-01-12T12:00:00Z')`,
        [calendarId, poolId, cycleId],
      )
      const ambiguous = await lireCalendriers(client, authorized, [], referenceMs, horizonSeconds)
      await expect(lirePools(client, authorized, ambiguous.calendars, referenceMs, horizonSeconds)).rejects.toThrow('chevauchantes')
    })
  })
})
