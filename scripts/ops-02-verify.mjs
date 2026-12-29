#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import pg from 'pg'

import {
  construirePhotographieDansTransaction,
  contexteDomainDepuisPhotographie,
  deplacerOperation,
  enTransaction,
  readGanttProjection,
} from '../packages/persistence/dist/index.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const WORKER = resolve(ROOT, 'apps/worker/dist/index.js')

function delay(ms) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms))
}

function isolatedDatabase(value) {
  const url = new URL(value)
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname) || !/_(ops02_source|ops02_target)$/.test(url.pathname)) {
    throw new Error('base loopback *_ops02_source ou *_ops02_target requise')
  }
  return url
}

async function counts(pool) {
  const result = await pool.query(`SELECT
    (SELECT count(*)::int FROM plan_version) AS versions,
    (SELECT count(*)::int FROM plan_segment_active) AS segments,
    (SELECT count(*)::int FROM command_receipt) AS receipts,
    (SELECT count(*)::int FROM simulation_result) AS results`)
  return result.rows[0]
}

export async function actorAndSection(pool) {
  const result = await pool.query(`SELECT sec.id AS section_id, u.id AS actor_id
    FROM section sec
    JOIN scope s ON s.kind = 'section' AND s.ref_id = sec.id
    JOIN user_role ur ON ur.scope_id = s.id AND ur.role_code = 'ordonnanceur'
    JOIN mespa_user u ON u.id = ur.user_id AND u.disabled_at IS NULL
    WHERE EXISTS (SELECT 1 FROM plan_segment_active p WHERE p.section_id = sec.id)
    ORDER BY sec.id, u.id LIMIT 1`)
  const row = result.rows[0]
  if (!row) throw new Error('aucun ordonnanceur de section disponible pour la lecture restaurée')
  return { sectionId: row.section_id, actorId: row.actor_id }
}

async function readPlan(pool, actor) {
  const bounds = await pool.query('SELECT min(start_at) AS min, max(end_at) AS max FROM plan_segment_active WHERE section_id = $1', [actor.sectionId])
  const reference = new Date(process.env.MESPA_OPS02_REFERENCE_DATE ?? '2027-01-11T00:00:00.000Z')
  const from = bounds.rows[0].min ? new Date(bounds.rows[0].min.getTime() - 3600_000) : reference
  const to = bounds.rows[0].max ? new Date(bounds.rows[0].max.getTime() + 3600_000) : new Date(reference.getTime() + 30 * 86400_000)
  const projection = await readGanttProjection(pool, {
    sectionId: actor.sectionId,
    actorId: actor.actorId,
    referenceDate: reference,
    from: from.toISOString(),
    to: to.toISOString(),
    limit: 1000,
  })
  return { version: projection.version, segments: projection.segments.length, sourceRevision: projection.sourceRevision }
}

async function startWorker(pool, workerId) {
  const before = await pool.query('SELECT count(*)::int AS count FROM worker_heartbeat WHERE worker_id = $1', [workerId])
  const child = spawn(process.execPath, [WORKER], {
    cwd: ROOT,
    detached: true,
    env: {
      ...process.env,
      MESPA_WORKER_ID: workerId,
      MESPA_WORKER_INTERVAL_MS: '1000',
      MESPA_WORKER_LEASE_SECONDS: process.env.MESPA_OPS02_WORKER_LEASE_SECONDS ?? '2',
      MESPA_WORKER_BUDGET_SECONDS: process.env.MESPA_OPS02_WORKER_BUDGET_SECONDS ?? '30',
      NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', chunk => { logs += String(chunk) })
  child.stderr.on('data', chunk => { logs += String(chunk) })
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`worker arrêté pendant le démarrage: ${logs}`)
    const current = await pool.query('SELECT count(*)::int AS count FROM worker_heartbeat WHERE worker_id = $1', [workerId])
    if (current.rows[0].count > before.rows[0].count) return { child, logs: () => logs }
    await delay(250)
  }
  throw new Error(`worker indisponible: ${logs}`)
}

async function stopWorker(worker) {
  if (!worker || worker.child.exitCode !== null || worker.child.signalCode !== null) return
  const exited = once(worker.child, 'exit')
  try {
    process.kill(-worker.child.pid, 'SIGTERM')
  } catch {
    worker.child.kill('SIGTERM')
  }
  let timer
  await Promise.race([
    exited,
    new Promise(resolvePromise => {
      timer = setTimeout(resolvePromise, 5000)
      timer.unref()
    }),
  ])
  if (timer) clearTimeout(timer)
  if (worker.child.exitCode === null && worker.child.signalCode === null) {
    try {
      process.kill(-worker.child.pid, 'SIGKILL')
    } catch {
      worker.child.kill('SIGKILL')
    }
    await exited
  }
}

async function waitExpiredJobs(pool, jobIds) {
  if (jobIds.length === 0) return false
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const result = await pool.query('SELECT id, state FROM job WHERE id = ANY($1::uuid[])', [jobIds])
    if (result.rows.every(row => ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(row.state))) return true
    await delay(250)
  }
  return false
}

async function photographForMove(pool, actor) {
  const referenceDate = new Date(process.env.MESPA_OPS02_REFERENCE_DATE ?? '2027-01-11T00:00:00.000Z')
  return enTransaction(pool, async client => {
    const profile = await client.query('SELECT id FROM scheduling_profile WHERE section_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [actor.sectionId])
    if (!profile.rows[0]) throw new Error('profil de section absent pour le déplacement restauré')
    const photo = await construirePhotographieDansTransaction(client, {
      sectionId: actor.sectionId,
      acteurId: actor.actorId,
      correlationId: crypto.randomUUID(),
      referenceDate,
      horizonSeconds: Number(process.env.MESPA_OPS02_HORIZON_SECONDS ?? 30 * 86400),
      profileId: profile.rows[0].id,
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 5 },
      hypotheses: [],
      hypothesesCanonical: [],
    })
    const context = contexteDomainDepuisPhotographie(photo.input, referenceDate)
    return { input: photo.input, contexte: context.contexte }
  })
}

export async function moveWithWorkerStopped(pool, actor) {
  const photo = await photographForMove(pool, actor)
  const input = photo.input
  const activeByOperation = new Map()
  for (const segment of input.activeSegments ?? []) {
    const segments = activeByOperation.get(segment.operationId) ?? []
    segments.push(segment)
    activeByOperation.set(segment.operationId, segments)
  }
  const successors = new Set(input.operations.flatMap(operation => operation.predecessors.map(predecessor => predecessor.operationId)))
  const locked = new Set(input.locks.map(lock => lock.operationId))
  const referenceMs = Date.parse(input.referenceDate)
  const candidates = input.operations.filter(operation =>
    !operation.started && !locked.has(operation.id) && !successors.has(operation.id) && (activeByOperation.get(operation.id) ?? []).length > 0,
  ).sort((left, right) => {
    const leftStart = Math.min(...activeByOperation.get(left.id).map(segment => Date.parse(segment.startAt)))
    const rightStart = Math.min(...activeByOperation.get(right.id).map(segment => Date.parse(segment.startAt)))
    return rightStart - leftStart
  })
  const refusals = []
  for (const operation of candidates.slice(0, 20)) {
    const segments = activeByOperation.get(operation.id)
    const firstStart = Math.min(...segments.map(segment => Date.parse(segment.startAt)))
    const slotIds = new Set(segments.map(segment => segment.slotId))
    const slotEnd = Math.max(...(input.activeSegments ?? []).filter(segment => slotIds.has(segment.slotId)).map(segment => Date.parse(segment.endAt)))
    const target = slotEnd + 3600_000
    const shiftedEnd = Math.max(...segments.map(segment => Date.parse(segment.endAt))) + target - firstStart
    if (target - referenceMs < 0 || shiftedEnd - referenceMs > input.horizonSeconds * 1000) continue
    const order = input.workOrders.find(candidate => candidate.id === operation.orderId)
    const section = input.sections.find(candidate => candidate.id === order?.sectionId) ?? input.sections[0]
    if ((target - referenceMs) / 1000 < section.zones.limitedUntilSeconds) continue
    try {
      const result = await deplacerOperation(pool, {
        sectionId: input.sections[0].id,
        acteurId: actor.actorId,
        correlationId: crypto.randomUUID(),
        cleIdempotence: crypto.randomUUID(),
        motif: 'Vérification OPS-02 du déplacement worker arrêté sur données synthétiques',
        operationId: operation.id,
        nouveauDebut: new Date(target),
        versionAttendue: input.sourceRevision.planVersion,
        verrou: null,
        contexte: photo.contexte,
      })
      return { moved: true, version: result.version, operationId: operation.id, refusals }
    } catch (error) {
      refusals.push({ operationId: operation.id, code: error?.code ?? 'REFUSED', detail: error instanceof Error ? error.message : String(error) })
    }
  }
  return { moved: false, refusals }
}

export async function verifyRecovery(env = process.env) {
  if (env.MESPA_OPS02_VERIFY_APPROVAL !== 'VERIFICATION_ISOLE_AUTORISEE') {
    throw new Error('MESPA_OPS02_VERIFY_APPROVAL=VERIFICATION_ISOLE_AUTORISEE est requis')
  }
  isolatedDatabase(env.DATABASE_URL)
  if (!env.MESPA_PYTHON) throw new Error('MESPA_PYTHON est requis pour le worker réel')
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 })
  const workerId = `ops02-${crypto.randomUUID()}`
  let firstWorker
  let secondWorker
  try {
    const actor = await actorAndSection(pool)
    const before = await counts(pool)
    const readBefore = await readPlan(pool, actor)
    const expired = await pool.query("SELECT id FROM job WHERE state = 'RUNNING' AND lease_expires_at < now() ORDER BY created_at")
    const expiredIds = expired.rows.map(row => row.id)
    firstWorker = await startWorker(pool, workerId)
    await stopWorker(firstWorker)
    firstWorker = undefined
    secondWorker = await startWorker(pool, workerId)
    const terminalJobs = await waitExpiredJobs(pool, expiredIds)
    const recoveredJobs = await pool.query('SELECT id, state, attempt, last_error FROM job WHERE id = ANY($1::uuid[]) ORDER BY id', [expiredIds])
    const expiredLeaseRecovery = expiredIds.length > 0 && terminalJobs &&
      recoveredJobs.rows.every(row => row.state === 'SUCCEEDED')
    await stopWorker(secondWorker)
    secondWorker = undefined
    const after = await counts(pool)
    const duplicates = await pool.query('SELECT job_id FROM simulation_result GROUP BY job_id HAVING count(*) > 1')
    const noDuplicateEffect = before.versions === after.versions && before.segments === after.segments &&
      before.receipts === after.receipts && duplicates.rows.length === 0
    const readAfter = await readPlan(pool, actor)
    const move = await moveWithWorkerStopped(pool, actor)
    return {
      workerRestarted: true,
      expiredLeaseRecovery,
      expiredJobCount: expiredIds.length,
      recoveredJobs: recoveredJobs.rows,
      noDuplicateEffect,
      readBefore,
      readAfter,
      workerStoppedRead: readBefore.segments > 0 && readAfter.segments > 0,
      workerStoppedMove: move.moved,
      move,
      before,
      after,
    }
  } finally {
    await stopWorker(firstWorker)
    await stopWorker(secondWorker)
    await pool.end()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await verifyRecovery()
    console.log(JSON.stringify(result))
    if (!result.noDuplicateEffect || !result.workerStoppedRead || !result.workerStoppedMove || !result.expiredLeaseRecovery) process.exitCode = 2
  } catch (error) {
    console.error(`Vérification OPS-02 échouée: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
