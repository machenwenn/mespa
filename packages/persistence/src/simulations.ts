// Persistance des simulations et jobs (MES-012) : brouillons, cycle de vie,
// file de jobs avec bail à expiration et fencing par jeton, résultats revérifiés.
// Le worker ne détient jamais la seule copie d'un résultat : tout est relu depuis PostgreSQL.

import type { SolutionVerification } from '@mespa/contracts'
import type { PoolClient } from 'pg'

import { appendAudit, appendOutbox } from './planning.js'

// ---------------------------------------------------------------------------
// Entrées de simulation (photographies immuables et empreintées)
// ---------------------------------------------------------------------------

export interface SimulationInputRow {
  id: string
  fingerprint: string
  payload: unknown
  createdAt: Date
  snapshotVersion: number
  businessFingerprint: string | null
  parametersFingerprint: string | null
  scenarioDiff: unknown
}

interface EntreeRow {
  id: string
  fingerprint: string
  payload: unknown
  created_at: Date
  snapshot_version: number
  business_fingerprint: string | null
  parameters_fingerprint: string | null
  scenario_diff: unknown
}

const COLONNES_ENTREE = 'id, fingerprint, payload, created_at, snapshot_version, business_fingerprint, parameters_fingerprint, scenario_diff'

function mapEntree(row: EntreeRow): SimulationInputRow {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    payload: row.payload,
    createdAt: row.created_at,
    snapshotVersion: row.snapshot_version,
    businessFingerprint: row.business_fingerprint,
    parametersFingerprint: row.parameters_fingerprint,
    scenarioDiff: row.scenario_diff,
  }
}

export async function enregistrerEntreeSimulation(
  client: PoolClient,
  fingerprint: string,
  payload: unknown,
  metadata: { inputId?: string; snapshotVersion?: number; businessFingerprint?: string; parametersFingerprint?: string; scenarioDiff?: unknown } = {},
): Promise<SimulationInputRow> {
  await client.query(
    `INSERT INTO simulation_input (
       id, fingerprint, payload, snapshot_version, business_fingerprint, parameters_fingerprint, scenario_diff
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (fingerprint) DO NOTHING`,
    [
      metadata.inputId ?? crypto.randomUUID(),
      fingerprint,
      JSON.stringify(payload),
      metadata.snapshotVersion ?? 1,
      metadata.businessFingerprint ?? null,
      metadata.parametersFingerprint ?? null,
      metadata.scenarioDiff === undefined ? null : JSON.stringify(metadata.scenarioDiff),
    ],
  )
  const r = await client.query<EntreeRow>(`SELECT ${COLONNES_ENTREE} FROM simulation_input WHERE fingerprint = $1`, [fingerprint])
  const row = r.rows[0]
  if (!row) throw new Error('photographie de simulation non relue après insertion')
  return mapEntree(row)
}

export async function lireEntreeSimulation(client: PoolClient, inputId: string): Promise<SimulationInputRow | undefined> {
  const r = await client.query<EntreeRow>(`SELECT ${COLONNES_ENTREE} FROM simulation_input WHERE id = $1`, [inputId])
  const row = r.rows[0]
  return row ? mapEntree(row) : undefined
}

// ---------------------------------------------------------------------------
// Simulations (brouillons, cycle de vie)
// ---------------------------------------------------------------------------

export type CycleSimulation = 'DRAFT' | 'APPLIED' | 'DISCARDED' | 'STALE'

export interface SimulationRow {
  id: string
  sectionId: string
  authorId: string | null
  inputId: string
  cycle: CycleSimulation
  parentSimulationId: string | null
  correlationId: string | null
  label: string
  createdAt: Date
  updatedAt: Date
}

function mapSimulation(row: {
  id: string
  section_id: string
  author_id: string | null
  input_id: string
  cycle: string
  parent_simulation_id: string | null
  correlation_id: string | null
  label: string
  created_at: Date
  updated_at: Date
}): SimulationRow {
  return {
    id: row.id,
    sectionId: row.section_id,
    authorId: row.author_id,
    inputId: row.input_id,
    cycle: row.cycle as CycleSimulation,
    parentSimulationId: row.parent_simulation_id,
    correlationId: row.correlation_id,
    label: row.label,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const COLONNES_SIMULATION = 'id, section_id, author_id, input_id, cycle, parent_simulation_id, correlation_id, label, created_at, updated_at'

/** Crée un brouillon de simulation sur une entrée déjà enregistrée. */
export async function creerSimulation(
  client: PoolClient,
  input: { sectionId: string; authorId?: string; inputId: string; label?: string; parentSimulationId?: string; correlationId?: string },
): Promise<SimulationRow> {
  const r = await client.query(
    `INSERT INTO simulation (section_id, author_id, input_id, label, parent_simulation_id, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLONNES_SIMULATION}`,
    [input.sectionId, input.authorId ?? null, input.inputId, input.label ?? '', input.parentSimulationId ?? null, input.correlationId ?? null],
  )
  return mapSimulation(r.rows[0]!)
}

export async function lireSimulation(client: PoolClient, simulationId: string): Promise<SimulationRow | undefined> {
  const r = await client.query(`SELECT ${COLONNES_SIMULATION} FROM simulation WHERE id = $1`, [simulationId])
  const row = r.rows[0]
  return row ? mapSimulation(row) : undefined
}

/**
 * Fait passer une simulation à un nouveau cycle, uniquement depuis les états autorisés.
 * Retourne false si la transition est refusée (état courant incompatible).
 */
export async function transitionSimulation(
  client: PoolClient,
  simulationId: string,
  vers: CycleSimulation,
  depuis: CycleSimulation[],
): Promise<boolean> {
  const r = await client.query(
    `UPDATE simulation SET cycle = $2, updated_at = now()
     WHERE id = $1 AND cycle = ANY($3::text[]) RETURNING id`,
    [simulationId, vers, depuis],
  )
  return (r.rowCount ?? 0) > 0
}

export async function invaliderSimulationsReference(
  client: PoolClient,
  input: { sectionId: string; exceptSimulationId: string | null; planVersionId: string; acteurId: string; correlationId: string; now: Date },
): Promise<string[]> {
  const stale = await client.query<{ id: string }>(
    `WITH cibles AS (
       SELECT s.id FROM simulation s
       JOIN simulation_input si ON si.id = s.input_id
       WHERE s.section_id = $1 AND s.cycle = 'DRAFT'
         AND ($2::uuid IS NULL OR s.id <> $2::uuid)
         AND COALESCE(si.payload->'sourceRevision'->>'planVersionId', '') <> $3
       ORDER BY s.id FOR UPDATE OF s
     ), maj AS (
       UPDATE simulation s SET cycle = 'STALE', updated_at = $4
       FROM cibles c WHERE s.id = c.id RETURNING s.id
     )
     SELECT id FROM maj ORDER BY id`,
    [input.sectionId, input.exceptSimulationId, input.planVersionId, input.now],
  )
  const simulationIds = stale.rows.map(row => row.id)
  if (simulationIds.length === 0) return []
  await client.query(
    `UPDATE simulation_preview SET invalidated_at = $2
     WHERE simulation_id = ANY($1::uuid[]) AND consumed_at IS NULL AND invalidated_at IS NULL`,
    [simulationIds, input.now],
  )
  await client.query(
    `UPDATE job SET state = 'CANCELLED', finished_at = $2, updated_at = $2,
       lease_worker_id = NULL, lease_expires_at = NULL
     WHERE simulation_id = ANY($1::uuid[]) AND state IN ('QUEUED', 'RUNNING')`,
    [simulationIds, input.now],
  )
  await appendAudit(client, {
    actorId: input.acteurId,
    action: 'simulation.stale',
    entity: 'section',
    entityId: input.sectionId,
    scope: `section:${input.sectionId}`,
    correlationId: input.correlationId,
    result: 'ok',
    motive: 'La référence du plan a été remplacée par une nouvelle version',
    payload: { simulationIds, planVersionId: input.planVersionId },
  })
  await appendOutbox(client, input.sectionId, 'simulation.stale', {
    simulationIds,
    planVersionId: input.planVersionId,
    correlationId: input.correlationId,
  })
  return simulationIds
}

// ---------------------------------------------------------------------------
// Jobs (file d'attente, bail, fencing, annulation)
// ---------------------------------------------------------------------------

export type EtatJob = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'

export interface JobRow {
  id: string
  simulationId: string
  kind: string
  state: EtatJob
  attempt: number
  maxAttempts: number
  leaseToken: number | null
  leaseWorkerId: string | null
  lastWorkerId: string | null
  leaseExpiresAt: Date | null
  lastError: string | null
  createdAt: Date
  updatedAt: Date
  finishedAt: Date | null
}

function mapJob(row: {
  id: string
  simulation_id: string
  kind: string
  state: string
  attempt: number
  max_attempts: number
  lease_token: string | null
  lease_worker_id: string | null
  last_worker_id: string | null
  lease_expires_at: Date | null
  last_error: string | null
  created_at: Date
  updated_at: Date
  finished_at: Date | null
}): JobRow {
  return {
    id: row.id,
    simulationId: row.simulation_id,
    kind: row.kind,
    state: row.state as EtatJob,
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    leaseToken: row.lease_token === null ? null : Number(row.lease_token),
    leaseWorkerId: row.lease_worker_id,
    lastWorkerId: row.last_worker_id,
    leaseExpiresAt: row.lease_expires_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  }
}

const COLONNES_JOB =
  'id, simulation_id, kind, state, attempt, max_attempts, lease_token, lease_worker_id, last_worker_id, lease_expires_at, last_error, created_at, updated_at, finished_at'

/** Crée un job QUEUED pour une simulation. */
export async function creerJob(client: PoolClient, simulationId: string, kind = 'simulate'): Promise<JobRow> {
  const r = await client.query(
    `INSERT INTO job (simulation_id, kind) VALUES ($1, $2) RETURNING ${COLONNES_JOB}`,
    [simulationId, kind],
  )
  return mapJob(r.rows[0]!)
}

export async function lireJob(client: PoolClient, jobId: string): Promise<JobRow | undefined> {
  const r = await client.query(`SELECT ${COLONNES_JOB} FROM job WHERE id = $1`, [jobId])
  const row = r.rows[0]
  return row ? mapJob(row) : undefined
}

export interface BailAcquis {
  job: JobRow
  leaseToken: number
}

/**
 * Tente de prendre le bail d'un job QUEUED, ou de reprendre un job RUNNING dont le bail
 * a expiré (reprise sur incident, JOB-01). Le jeton de bail croît à chaque acquisition :
 * c'est lui qui fence les écritures tardives de l'ancien titulaire.
 *
 * Retourne undefined si aucun job n'est disponible pour ce worker.
 */
export async function acquerirBailJob(
  client: PoolClient,
  workerId: string,
  leaseSeconds: number,
): Promise<BailAcquis | undefined> {
  const r = await client.query(
    `WITH candidat AS (
       SELECT id FROM job
       WHERE state = 'QUEUED'
          OR (state = 'RUNNING' AND lease_expires_at < now())
       ORDER BY created_at
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE job SET
       state = 'RUNNING',
       attempt = job.attempt + 1,
       lease_token = COALESCE(job.lease_token, 0) + 1,
       lease_worker_id = $1,
       last_worker_id = $1,
       lease_expires_at = now() + ($2 || ' seconds')::interval,
       updated_at = now()
     WHERE id IN (SELECT id FROM candidat)
     RETURNING ${COLONNES_JOB}`,
    [workerId, leaseSeconds],
  )
  const row = r.rows[0]
  if (!row) return undefined
  const job = mapJob(row)
  return { job, leaseToken: job.leaseToken ?? 0 }
}

/** Renouvelle le bail d'un job RUNNING détenu par ce worker avec le bon jeton. */
export async function renouvelerBailJob(
  client: PoolClient,
  jobId: string,
  workerId: string,
  leaseToken: number,
  leaseSeconds: number,
): Promise<boolean> {
  const r = await client.query(
    `UPDATE job SET lease_expires_at = now() + ($4 || ' seconds')::interval, updated_at = now()
     WHERE id = $1 AND state = 'RUNNING' AND lease_worker_id = $2 AND lease_token = $3`,
    [jobId, workerId, leaseToken, leaseSeconds],
  )
  return (r.rowCount ?? 0) > 0
}

/**
 * Persiste le résultat d'un job en vérifiant le fencing : le bail doit encore appartenir
 * à ce worker avec ce jeton, et le job doit être RUNNING. Refuse toute écriture tardive
 * d'un ancien titulaire dont le bail a été repris (JOB-01).
 *
 * Retourne 'ok' si le résultat est persisté, 'stale' si le bail a été perdu,
 * 'cancelled' si le job a été annulé entre-temps.
 */
export async function persisterResultatJob(
  client: PoolClient,
  jobId: string,
  workerId: string,
  leaseToken: number,
  resultat: { solverStatus: string; payload: unknown; metrics?: Record<string, unknown> },
): Promise<'ok' | 'stale' | 'cancelled'> {
  // Revérification sous verrou : le bail peut avoir été repris entre la lecture et ici.
  // La transaction est gérée par l'appelant (enTransaction) ; pas de BEGIN/COMMIT imbriqué.
  const verrou = await client.query<{
    state: string
    lease_token: string | null
    lease_worker_id: string | null
    simulation_id: string
  }>(
    'SELECT state, lease_token, lease_worker_id, simulation_id FROM job WHERE id = $1 FOR UPDATE',
    [jobId],
  )
  const courant = verrou.rows[0]
  if (!courant) return 'stale'
  if (courant.state === 'CANCELLED') return 'cancelled'
  if (courant.state !== 'RUNNING') return 'stale'
  if (courant.lease_worker_id !== workerId || Number(courant.lease_token) !== leaseToken) return 'stale'

  await client.query(
    `INSERT INTO simulation_result (job_id, simulation_id, solver_status, payload, worker_id, metrics)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (job_id) DO NOTHING`,
    [jobId, courant.simulation_id, resultat.solverStatus, JSON.stringify(resultat.payload), workerId, JSON.stringify(resultat.metrics ?? {})],
  )
  await client.query(
    `UPDATE job SET state = 'SUCCEEDED', finished_at = now(), updated_at = now(),
       lease_worker_id = NULL, lease_expires_at = NULL
     WHERE id = $1`,
    [jobId],
  )
  return 'ok'
}

export async function persisterVerificationRefuseeJob(
  client: PoolClient,
  jobId: string,
  workerId: string,
  leaseToken: number,
  resultat: {
    solverStatus: string
    payload: unknown
    verification: SolutionVerification
    detail: string
    metrics?: Record<string, unknown>
  },
): Promise<'ok' | 'stale' | 'cancelled'> {
  const verrou = await client.query<{
    state: string
    lease_token: string | null
    lease_worker_id: string | null
    simulation_id: string
  }>(
    'SELECT state, lease_token, lease_worker_id, simulation_id FROM job WHERE id = $1 FOR UPDATE',
    [jobId],
  )
  const courant = verrou.rows[0]
  if (!courant) return 'stale'
  if (courant.state === 'CANCELLED') return 'cancelled'
  if (courant.state !== 'RUNNING') return 'stale'
  if (courant.lease_worker_id !== workerId || Number(courant.lease_token) !== leaseToken) return 'stale'

  const payload = resultat.payload !== null && typeof resultat.payload === 'object' && !Array.isArray(resultat.payload)
    ? { ...resultat.payload as Record<string, unknown>, verification: resultat.verification }
    : { resultatBrut: resultat.payload, verification: resultat.verification }
  await client.query(
    `INSERT INTO simulation_result (job_id, simulation_id, solver_status, payload, worker_id, metrics)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (job_id) DO NOTHING`,
    [jobId, courant.simulation_id, resultat.solverStatus, JSON.stringify(payload), workerId, JSON.stringify(resultat.metrics ?? {})],
  )
  await client.query(
    `UPDATE job SET state = 'FAILED', last_error = $4, finished_at = now(), updated_at = now(),
       lease_worker_id = NULL, lease_expires_at = NULL
     WHERE id = $1 AND lease_worker_id = $2 AND lease_token = $3`,
    [jobId, workerId, leaseToken, resultat.detail.slice(0, 2000)],
  )
  const simulation = await client.query<{ section_id: string; author_id: string | null }>(
    'SELECT section_id, author_id FROM simulation WHERE id = $1',
    [courant.simulation_id],
  )
  await appendAudit(client, {
    actorId: simulation.rows[0]?.author_id ?? null,
    action: 'simulation.verification.refused',
    entity: 'simulation',
    entityId: courant.simulation_id,
    scope: `section:${simulation.rows[0]?.section_id ?? ''}`,
    correlationId: resultat.verification.correlationId,
    result: 'refused',
    motive: resultat.detail.slice(0, 1000),
    payload: {
      jobId,
      controllerVersion: resultat.verification.controllerVersion,
      inputFingerprint: resultat.verification.inputFingerprint,
      resultFingerprint: resultat.verification.resultFingerprint,
      violations: resultat.verification.violations,
    },
  })
  return 'ok'
}

/** Marque un job en échec (toujours avec vérification du bail pour ne pas écraser un reprise). */
export async function echouerJob(
  client: PoolClient,
  jobId: string,
  workerId: string,
  leaseToken: number,
  erreur: string,
): Promise<'ok' | 'stale'> {
  const r = await client.query(
    `UPDATE job SET state = 'FAILED', last_error = $4, finished_at = now(), updated_at = now(),
       lease_worker_id = NULL, lease_expires_at = NULL
     WHERE id = $1 AND state = 'RUNNING' AND lease_worker_id = $2 AND lease_token = $3`,
    [jobId, workerId, leaseToken, erreur.slice(0, 2000)],
  )
  return (r.rowCount ?? 0) > 0 ? 'ok' : 'stale'
}

/** Remet un job en file (nouvelle tentative) si le bail est perdu mais les tentatives restent. */
export async function remaettreEnFileJob(client: PoolClient, jobId: string): Promise<boolean> {
  const r = await client.query(
    `UPDATE job SET state = 'QUEUED', lease_worker_id = NULL, lease_expires_at = NULL,
       lease_token = NULL, updated_at = now()
     WHERE id = $1 AND state = 'RUNNING' AND attempt < max_attempts`,
    [jobId],
  )
  return (r.rowCount ?? 0) > 0
}

/** Annule un job (QUEUED ou RUNNING). Le worker titulaire refusera toute écriture tardive. */
export async function annulerJob(client: PoolClient, jobId: string): Promise<boolean> {
  const r = await client.query(
    `UPDATE job SET state = 'CANCELLED', finished_at = now(), updated_at = now(),
       lease_worker_id = NULL, lease_expires_at = NULL
     WHERE id = $1 AND state IN ('QUEUED', 'RUNNING')`,
    [jobId],
  )
  return (r.rowCount ?? 0) > 0
}

// ---------------------------------------------------------------------------
// Résultats de simulation
// ---------------------------------------------------------------------------

export interface SimulationResultRow {
  id: string
  jobId: string
  simulationId: string
  solverStatus: string
  workerId: string | null
  payload: unknown
  metrics: Record<string, unknown>
  createdAt: Date
}

export async function lireResultatSimulation(
  client: PoolClient,
  simulationId: string,
): Promise<SimulationResultRow | undefined> {
  const r = await client.query<{
    id: string
    job_id: string
    simulation_id: string
    solver_status: string
    worker_id: string | null
    payload: unknown
    metrics: Record<string, unknown>
    created_at: Date
  }>(
    `SELECT id, job_id, simulation_id, solver_status, worker_id, payload, metrics, created_at
     FROM simulation_result WHERE simulation_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [simulationId],
  )
  const row = r.rows[0]
  if (!row) return undefined
  return {
    id: row.id,
    jobId: row.job_id,
    simulationId: row.simulation_id,
    solverStatus: row.solver_status,
    workerId: row.worker_id,
    payload: row.payload,
    metrics: row.metrics,
    createdAt: row.created_at,
  }
}
