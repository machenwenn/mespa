// Référentiels PostgreSQL : site, sections, ressources/slots, effectifs, calendriers (MES-010).
// Chaque table a un propriétaire explicite ; le domaine reste indépendant du SQL.

import type { PoolClient } from 'pg'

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
  for (const p of plages) {
    await client.query(
      'INSERT INTO staffing_window (pool_id, start_at, end_at, headcount) VALUES ($1, $2, $3, $4)',
      [poolId, p.startAt, p.endAt, p.headcount],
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

export async function lireExceptionsCalendrier(client: PoolClient, calendarId: string) {
  const r = await client.query<{ kind: string; start_at: Date; end_at: Date; label: string }>(
    'SELECT kind, start_at, end_at, label FROM calendar_exception WHERE calendar_id = $1 ORDER BY start_at',
    [calendarId],
  )
  return r.rows.map(row => ({ kind: row.kind as 'closure' | 'maintenance', startAt: row.start_at, endAt: row.end_at, label: row.label }))
}
