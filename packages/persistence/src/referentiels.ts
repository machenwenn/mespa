// Référentiels PostgreSQL : site, sections, ressources/slots, effectifs, calendriers (MES-010).
// Chaque table a un propriétaire explicite ; le domaine reste indépendant du SQL.

import type { PoolClient } from 'pg'

import { ErreurCommandePlanning } from './erreurs.js'
import { verrouillerPerimetreSections } from './verrous.js'

export interface SiteRow {
  id: string
  code: string
  timezone: string
}

export async function creerSite(client: PoolClient, code: string, timezone = 'Europe/Paris'): Promise<SiteRow> {
  const r = await client.query<SiteRow>(
    'INSERT INTO site (code, timezone) VALUES ($1, $2) RETURNING id, code, timezone',
    [code, timezone],
  )
  return r.rows[0]!
}

export async function creerSection(client: PoolClient, siteId: string, code: string, name: string): Promise<string> {
  const r = await client.query<{ id: string }>(
    'INSERT INTO section (site_id, code, name) VALUES ($1, $2, $3) RETURNING id',
    [siteId, code, name],
  )
  return r.rows[0]!.id
}

export async function creerRessource(client: PoolClient, sectionId: string, code: string, slotLabel: string, kind = 'machine', initialSetupKey: string | null = null): Promise<{ resourceId: string; slotId: string }> {
  const res = await client.query<{ id: string }>(
    'INSERT INTO resource (section_id, code, kind) VALUES ($1, $2, $3) RETURNING id',
    [sectionId, code, kind],
  )
  const resourceId = res.rows[0]!.id
  const slot = await client.query<{ id: string }>(
    'INSERT INTO resource_slot (resource_id, label, initial_setup_key) VALUES ($1, $2, $3) RETURNING id',
    [resourceId, slotLabel, initialSetupKey],
  )
  return { resourceId, slotId: slot.rows[0]!.id }
}

export async function creerPoolEffectif(client: PoolClient, sectionId: string, code: string): Promise<string> {
  const r = await client.query<{ id: string }>(
    'INSERT INTO workforce_pool (section_id, code) VALUES ($1, $2) RETURNING id',
    [sectionId, code],
  )
  return r.rows[0]!.id
}

export interface PlageEffectif {
  startAt: Date
  endAt: Date
  headcount: number
}

export async function declarerEffectif(client: PoolClient, poolId: string, plages: PlageEffectif[]): Promise<void> {
  const sections = await client.query<{ section_id: string }>(
    `SELECT section_id FROM workforce_pool WHERE id = $1
     UNION
     SELECT section_id FROM workforce_pool_section WHERE pool_id = $1`,
    [poolId],
  )
  await verrouillerPerimetreSections(client, sections.rows.map(row => row.section_id))
  const ordered = [...plages].sort((a, b) => a.startAt.getTime() - b.startAt.getTime())
  for (let index = 0; index < ordered.length; index += 1) {
    const plage = ordered[index]!
    if (!Number.isFinite(plage.startAt.getTime()) || !Number.isFinite(plage.endAt.getTime()) ||
      plage.endAt.getTime() <= plage.startAt.getTime() || !Number.isSafeInteger(plage.headcount) || plage.headcount < 0) {
      throw new Error(`plage d’effectif invalide pour ${poolId}`)
    }
    if (index > 0 && plage.startAt.getTime() < ordered[index - 1]!.endAt.getTime()) {
      throw new Error(`chevauchement ambigu des plages d’effectif pour ${poolId}`)
    }
    const existing = await client.query(
      'SELECT 1 FROM staffing_window WHERE pool_id = $1 AND start_at < $3 AND end_at > $2 LIMIT 1',
      [poolId, plage.startAt, plage.endAt],
    )
    if (existing.rowCount !== 0) throw new Error(`chevauchement ambigu des plages d’effectif pour ${poolId}`)
    await client.query(
      'INSERT INTO staffing_window (pool_id, start_at, end_at, headcount) VALUES ($1, $2, $3, $4)',
      [poolId, plage.startAt, plage.endAt, plage.headcount],
    )
  }
}

export async function lireEffectifs(client: PoolClient, poolId: string): Promise<PlageEffectif[]> {
  const r = await client.query<{ start_at: Date; end_at: Date; headcount: number }>(
    'SELECT start_at, end_at, headcount FROM staffing_window WHERE pool_id = $1 ORDER BY start_at',
    [poolId],
  )
  return r.rows.map(row => ({ startAt: row.start_at, endAt: row.end_at, headcount: row.headcount }))
}

export async function creerCalendrier(
  client: PoolClient,
  siteId: string,
  label: string,
  exceptions: { kind: 'closure' | 'maintenance'; startAt: Date; endAt: Date; label: string }[],
): Promise<string> {
  const sections = await client.query<{ id: string }>('SELECT id FROM section WHERE site_id = $1 ORDER BY id', [siteId])
  await verrouillerPerimetreSections(client, sections.rows.map(row => row.id))
  const r = await client.query<{ id: string }>(
    'INSERT INTO calendar (site_id, label) VALUES ($1, $2) RETURNING id',
    [siteId, label],
  )
  const calendarId = r.rows[0]!.id
  for (const e of exceptions) {
    await client.query(
      'INSERT INTO calendar_exception (calendar_id, kind, start_at, end_at, label) VALUES ($1, $2, $3, $4, $5)',
      [calendarId, e.kind, e.startAt, e.endAt, e.label],
    )
  }
  return calendarId
}

export async function ajouterExceptionCalendrier(
  client: PoolClient,
  calendarId: string,
  exception: { kind: 'closure' | 'maintenance'; startAt: Date; endAt: Date; label: string },
): Promise<string> {
  if (exception.endAt <= exception.startAt || !exception.label.trim()) {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'exception de calendrier invalide')
  }
  const sections = await client.query<{ section_id: string }>(
    `SELECT r.section_id FROM calendar_assignment a
     JOIN resource r ON r.id = a.resource_id WHERE a.calendar_id = $1
     UNION
     SELECT wp.section_id FROM calendar_assignment a
     JOIN workforce_pool wp ON wp.id = a.pool_id WHERE a.calendar_id = $1
     UNION
     SELECT wps.section_id FROM calendar_assignment a
     JOIN workforce_pool_section wps ON wps.pool_id = a.pool_id WHERE a.calendar_id = $1`,
    [calendarId],
  )
  await verrouillerPerimetreSections(client, sections.rows.map(row => row.section_id))
  const conflict = await client.query<{ operation_id: string }>(
    `SELECT psa.operation_id FROM plan_segment_active psa
     WHERE psa.start_at < $3 AND psa.end_at > $2
       AND (
         EXISTS (
           SELECT 1 FROM calendar_assignment a
           JOIN resource_slot sl ON sl.resource_id = a.resource_id
           WHERE a.calendar_id = $1 AND sl.id = psa.slot_id
             AND a.from_at < $3 AND a.to_at > $2
         )
         OR EXISTS (
           SELECT 1 FROM calendar_assignment a
           JOIN work_order_operation_workforce wof ON wof.pool_id = a.pool_id
           WHERE a.calendar_id = $1 AND wof.operation_id = psa.operation_id
             AND a.from_at < $3 AND a.to_at > $2
         )
       )
     LIMIT 1`,
    [calendarId, exception.startAt, exception.endAt],
  )
  if (conflict.rows[0]) {
    throw new ErreurCommandePlanning('CONFLICT', 'exception incompatible avec un segment actif : déplacement ou recalcul requis')
  }
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO calendar_exception (calendar_id, kind, start_at, end_at, label)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [calendarId, exception.kind, exception.startAt, exception.endAt, exception.label],
  )
  return inserted.rows[0]!.id
}

export async function lireExceptionsCalendrier(client: PoolClient, calendarId: string) {
  const r = await client.query<{ kind: string; start_at: Date; end_at: Date; label: string }>(
    'SELECT kind, start_at, end_at, label FROM calendar_exception WHERE calendar_id = $1 ORDER BY start_at',
    [calendarId],
  )
  return r.rows.map(row => ({ kind: row.kind as 'closure' | 'maintenance', startAt: row.start_at, endAt: row.end_at, label: row.label }))
}
