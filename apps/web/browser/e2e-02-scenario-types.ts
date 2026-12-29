import type { BrowserContext, Page } from '@playwright/test'
import type { Pool } from 'pg'

import type { E2ERuntime } from './e2e-02-runtime'
import type { E2EWorld } from './e2e-02-types'

export interface ScenarioContext {
  runtime: E2ERuntime
  world: E2EWorld
  profile: 'MICRO' | 'ATELIER'
  adminContext: BrowserContext
  adminPage: Page
  contextA: BrowserContext
  pageA: Page
  contextB: BrowserContext
  pageB: Page
  orderKeys: [string, string]
  secondSectionOrderKey: string
  initialVersion: number
  errors: string[]
  record: (key: string, value: unknown) => void
}

export async function postCsrf(
  context: BrowserContext,
  runtime: E2ERuntime,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const csrfResponse = await context.request.get(`${runtime.baseURL}/api/v1/auth/csrf`)
  if (!csrfResponse.ok()) throw new Error(`CSRF indisponible (${csrfResponse.status()})`)
  const { token } = await csrfResponse.json() as { token: string }
  return context.request.post(`${runtime.baseURL}${path}`, {
    headers: { 'content-type': 'application/json', 'x-mespa-csrf': token, origin: runtime.baseURL, ...headers },
    data: body,
  })
}

export async function planSnapshot(pool: Pool, sectionId: string) {
  const result = await pool.query<{
    versions: number
    current_version: number | null
    locks: number
    results: number
    segments: number
  }>(`
    SELECT
      (SELECT count(*)::int FROM plan_version WHERE section_id = $1) AS versions,
      (SELECT max(version) FROM plan_version WHERE section_id = $1) AS current_version,
      (SELECT count(*)::int FROM manual_lock WHERE section_id = $1 AND removed_at IS NULL) AS locks,
      (SELECT count(*)::int FROM simulation_result sr JOIN simulation s ON s.id = sr.simulation_id WHERE s.section_id = $1) AS results,
      (SELECT count(*)::int FROM plan_segment_active WHERE section_id = $1) AS segments
  `, [sectionId])
  return result.rows[0]!
}

export async function versionRows(pool: Pool, sectionId: string) {
  const result = await pool.query<{ id: string; version: number }>(
    'SELECT id, version FROM plan_version WHERE section_id = $1 ORDER BY version',
    [sectionId],
  )
  return result.rows
}
