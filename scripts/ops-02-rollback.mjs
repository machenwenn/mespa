#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import pg from 'pg'

import { compareSnapshots, snapshotDatabase } from './ops-02.mjs'

async function main() {
  if (process.env.MESPA_OPS02_ROLLBACK_APPROVAL !== 'RETOUR_APPLICATIF_AUTORISE') {
    throw new Error('MESPA_OPS02_ROLLBACK_APPROVAL=RETOUR_APPLICATIF_AUTORISE est requis')
  }
  const previousDir = resolve(process.env.MESPA_OPS02_PREVIOUS_APP_DIR ?? '')
  const expectedCommit = process.env.MESPA_OPS02_PREVIOUS_COMMIT ?? ''
  if (!/^[0-9a-f]{40}$/.test(expectedCommit)) throw new Error('commit applicatif précédent requis')
  const actualCommit = execFileSync('git', ['-C', previousDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (actualCommit !== expectedCommit) throw new Error('artefact précédent différent du commit confirmé')
  execFileSync('git', ['merge-base', '--is-ancestor', expectedCommit, 'HEAD'])
  const url = new URL(process.env.DATABASE_URL)
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname) || !/_(ops02_source|ops02_target)$/.test(url.pathname)) {
    throw new Error('base loopback *_ops02_source ou *_ops02_target requise')
  }
  const before = await snapshotDatabase(process.env.DATABASE_URL)
  const previous = await import(pathToFileURL(resolve(previousDir, 'packages/persistence/dist/index.js')).href)
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 })
  try {
    const context = await pool.query(`SELECT s.id AS simulation_id, sec.id AS section_id, u.id AS actor_id
      FROM section sec
      JOIN scope sc ON sc.kind = 'section' AND sc.ref_id = sec.id
      JOIN user_role ur ON ur.scope_id = sc.id AND ur.role_code = 'ordonnanceur'
      JOIN mespa_user u ON u.id = ur.user_id AND u.disabled_at IS NULL
      JOIN LATERAL (
        SELECT id FROM simulation WHERE section_id = sec.id ORDER BY created_at DESC, id DESC LIMIT 1
      ) s ON TRUE
      WHERE EXISTS (SELECT 1 FROM plan_segment_active p WHERE p.section_id = sec.id)
      ORDER BY sec.id, u.id LIMIT 1`)
    const row = context.rows[0]
    if (!row) throw new Error('simulation et ordonnanceur requis pour la lecture précédente')
    const client = await pool.connect()
    let result
    let projection
    try {
      result = await previous.lireResultatSimulation(client, row.simulation_id)
      projection = await previous.readGanttProjection(pool, {
        sectionId: row.section_id,
        actorId: row.actor_id,
        referenceDate: new Date(process.env.MESPA_OPS02_REFERENCE_DATE ?? '2027-01-11T00:00:00.000Z'),
        from: process.env.MESPA_OPS02_REFERENCE_DATE ?? '2027-01-11T00:00:00.000Z',
        to: new Date(Date.parse(process.env.MESPA_OPS02_REFERENCE_DATE ?? '2027-01-11T00:00:00.000Z') + 30 * 86400_000).toISOString(),
        limit: 200,
      })
    } finally {
      client.release()
    }
    if (!result) throw new Error('résultat illisible par le consommateur précédent')
    const after = await snapshotDatabase(process.env.DATABASE_URL)
    const comparison = compareSnapshots(before, after)
    const output = {
      applicationRollbackChecked: comparison.equal && projection.version > 0 && projection.segments.length > 0 && ['OPTIMAL', 'FEASIBLE'].includes(result.solverStatus),
      previousCommit: actualCommit,
      resultSolverStatus: result.solverStatus,
      planVersion: projection.version,
      projectionSegments: projection.segments.length,
      historyPreserved: comparison.equal,
      differences: comparison.differences,
    }
    console.log(JSON.stringify(output))
    if (!output.applicationRollbackChecked) process.exitCode = 2
  } finally {
    await pool.end()
  }
}

main().catch(error => {
  console.error(`Retour applicatif OPS-02 échoué: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
