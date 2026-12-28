import type { PoolClient } from 'pg'

import { ErreurCommandePlanning } from './erreurs.js'

export interface VersionVerrouillee {
  id: string
  version: number
}

export async function verrouillerPerimetreSections(
  client: PoolClient,
  sectionIds: string[],
): Promise<Map<string, VersionVerrouillee>> {
  const ids = [...new Set(sectionIds)].sort()
  const versions = new Map<string, VersionVerrouillee>()
  if (ids.length === 0) return versions
  const sections = await client.query<{ id: string }>(
    'SELECT id FROM section WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
    [ids],
  )
  if (sections.rowCount !== ids.length) {
    throw new ErreurCommandePlanning('NOT_FOUND', 'une section du périmètre est introuvable')
  }
  await client.query(
    `SELECT wp.id FROM workforce_pool wp
     WHERE wp.section_id = ANY($1::uuid[])
        OR EXISTS (
          SELECT 1 FROM workforce_pool_section wps
          WHERE wps.pool_id = wp.id AND wps.section_id = ANY($1::uuid[])
        )
     ORDER BY wp.id
     FOR UPDATE`,
    [ids],
  )
  const courante = await client.query<{ section_id: string; id: string; version: number }>(
    `SELECT pv.section_id, pv.id, pv.version
     FROM section s
     CROSS JOIN LATERAL (
       SELECT id, section_id, version FROM plan_version
       WHERE section_id = s.id ORDER BY version DESC LIMIT 1
     ) pv
     WHERE s.id = ANY($1::uuid[])
     ORDER BY s.id
     FOR UPDATE OF pv`,
    [ids],
  )
  for (const row of courante.rows) {
    versions.set(row.section_id, { id: row.id, version: row.version })
  }
  return versions
}
