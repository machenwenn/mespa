#!/usr/bin/env node
import pg from 'pg'

import {
  acquerirBailJob,
  enTransaction,
  soumettreSimulationServeur,
} from '../packages/persistence/dist/index.js'

async function main() {
  if (process.env.MESPA_OPS02_PREPARE_APPROVAL !== 'PREPARATION_ISOLE_AUTORISEE') {
    throw new Error('MESPA_OPS02_PREPARE_APPROVAL=PREPARATION_ISOLE_AUTORISEE est requis')
  }
  const url = new URL(process.env.DATABASE_URL)
  const isolated = ['127.0.0.1', 'localhost', '::1'].includes(url.hostname) &&
    (url.pathname.endsWith('_ops02_source') || url.pathname.endsWith('_ops02_target'))
  if (!isolated) throw new Error('base loopback *_ops02_source ou *_ops02_target requise')
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 })
  try {
    const active = await pool.query("SELECT count(*)::int AS count FROM job WHERE state IN ('QUEUED', 'RUNNING')")
    if (active.rows[0].count !== 0) throw new Error('un job actif existe déjà ; préparation OPS-02 refusée')
    const context = await pool.query(`SELECT sec.id AS section_id, u.id AS actor_id, sp.id AS profile_id, w.id AS work_order_id
      FROM section sec
      JOIN scope s ON s.kind = 'section' AND s.ref_id = sec.id
      JOIN user_role ur ON ur.scope_id = s.id AND ur.role_code = 'ordonnanceur'
      JOIN mespa_user u ON u.id = ur.user_id AND u.disabled_at IS NULL
      JOIN LATERAL (
        SELECT id FROM scheduling_profile WHERE section_id = sec.id ORDER BY created_at DESC, id DESC LIMIT 1
      ) sp ON TRUE
      JOIN LATERAL (
        SELECT id FROM work_order WHERE section_id = sec.id AND state IN ('RELEASED', 'IN_PROGRESS') ORDER BY created_at, id LIMIT 1
      ) w ON TRUE
      ORDER BY sec.id, u.id LIMIT 1`)
    const row = context.rows[0]
    if (!row) throw new Error('section, ordonnanceur, profil et OF réel requis pour préparer le job')
    const accepted = await soumettreSimulationServeur(pool, {
      acteurId: row.actor_id,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      referenceDate: new Date(process.env.MESPA_OPS02_REFERENCE_DATE ?? '2027-01-11T00:00:00.000Z'),
      commande: {
        schemaVersion: 1,
        sectionId: row.section_id,
        horizonSeconds: Number(process.env.MESPA_OPS02_HORIZON_SECONDS ?? 30 * 86400),
        profileId: row.profile_id,
        workOrderIds: [row.work_order_id],
        label: 'Job réel pour exercice de reprise OPS-02',
        parameters: { seed: 42, threads: 1, timeBudgetSeconds: Number(process.env.MESPA_OPS02_WORKER_BUDGET_SECONDS ?? 5) },
        hypotheses: [],
      },
    })
    const bail = await enTransaction(pool, client => acquerirBailJob(client, 'ops02-crash-avant-restauration', 1))
    if (!bail || bail.job.id !== accepted.jobId) throw new Error('le bail acquis ne correspond pas au job préparé')
    await new Promise(resolvePromise => setTimeout(resolvePromise, 1200))
    const current = await pool.query('SELECT state, lease_expires_at < now() AS expired FROM job WHERE id = $1', [accepted.jobId])
    if (current.rows[0].state !== 'RUNNING' || current.rows[0].expired !== true) {
      throw new Error('le job préparé n’est pas réellement expiré')
    }
    console.log(JSON.stringify({
      simulationId: accepted.simulationId,
      jobId: accepted.jobId,
      inputId: accepted.inputId,
      state: current.rows[0].state,
      expired: current.rows[0].expired,
    }))
  } finally {
    await pool.end()
  }
}

main().catch(error => {
  console.error(`Préparation OPS-02 échouée: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
