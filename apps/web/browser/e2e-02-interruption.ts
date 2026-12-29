import { expect } from '@playwright/test'

import { submitAtelierFullSimulation } from './e2e-02-orders'
import { planSnapshot, type ScenarioContext } from './e2e-02-scenario-types'

async function waitLeaseExpired(ctx: ScenarioContext, jobId: string): Promise<void> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const result = await ctx.runtime.pool.query<{ expired: boolean; state: string }>(
      'SELECT lease_expires_at <= now() AS expired, state FROM job WHERE id = $1',
      [jobId],
    )
    if (result.rows[0]!.state !== 'RUNNING') throw new Error(`job interrompu dans un état inattendu: ${result.rows[0]!.state}`)
    if (result.rows[0]!.expired) return
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`bail du job ${jobId} non expiré dans le délai borné`)
}

export async function runAtelierInterruption(ctx: ScenarioContext): Promise<void> {
  const { world, runtime } = ctx
  const sectionA = world.sections.A.id
  const before = await planSnapshot(runtime.pool, sectionA)
  await runtime.stopWorker()
  const acceptedA = await submitAtelierFullSimulation(runtime.pool, world, 'A')
  const acceptedB = await submitAtelierFullSimulation(runtime.pool, world, 'B')
  const queued = await runtime.pool.query<{ state: string }>('SELECT state FROM job WHERE id = ANY($1::uuid[]) ORDER BY created_at', [[acceptedA.jobId, acceptedB.jobId]])
  expect(queued.rows.map(row => row.state)).toEqual(['QUEUED', 'QUEUED'])
  await runtime.startWorker()
  const solverLog = await runtime.waitForWorkerLog(`job ${acceptedA.jobId} : processus CP-SAT démarré`)
  const running = await runtime.waitJob(acceptedA.jobId, 'RUNNING')
  const solverProcessId = Number(/pid (\d+)/.exec(solverLog)?.[1])
  expect(Number.isInteger(solverProcessId)).toBe(true)
  await runtime.stopWorker('SIGKILL')
  await waitLeaseExpired(ctx, acceptedA.jobId)
  await runtime.startWorker()
  const [finalA, finalB] = await Promise.all([
    runtime.waitJob(acceptedA.jobId, 'SUCCEEDED', 300_000),
    runtime.waitJob(acceptedB.jobId, 'SUCCEEDED', 300_000),
  ])
  expect(finalA.decision).toBe('ACCEPTED')
  expect(finalB.decision).toBe('ACCEPTED')
  const stored = await runtime.pool.query<{
    job_id: string
    attempt: number
    lease_token: string
    results: number
    decision: string
    operations: { orderId: string }[]
  }>(
    `SELECT j.id AS job_id, j.attempt, j.lease_token,
       (SELECT count(*)::int FROM simulation_result WHERE job_id = j.id) AS results,
       sr.payload->'verification'->>'decision' AS decision,
       si.payload->'operations' AS operations
     FROM job j
     JOIN simulation s ON s.id = j.simulation_id
     JOIN simulation_input si ON si.id = s.input_id
     JOIN simulation_result sr ON sr.job_id = j.id
     WHERE j.id = ANY($1::uuid[]) ORDER BY j.created_at`,
    [[acceptedA.jobId, acceptedB.jobId]],
  )
  expect(stored.rows).toHaveLength(2)
  expect(stored.rows[0]!.attempt).toBeGreaterThanOrEqual(running.attempts + 1)
  expect(Number(stored.rows[0]!.lease_token)).toBeGreaterThan(Number(running.lease_token))
  for (const row of stored.rows) {
    expect(row.results).toBe(1)
    expect(row.decision).toBe('ACCEPTED')
    expect(row.operations).toHaveLength(250)
  }
  const after = await planSnapshot(runtime.pool, sectionA)
  expect(after).toMatchObject({
    versions: before.versions,
    current_version: before.current_version,
    locks: before.locks,
    segments: before.segments,
    results: before.results + 1,
  })
  ctx.record('atelierInterruption', {
    jobA: acceptedA.jobId,
    jobB: acceptedB.jobId,
    solverProcessId,
    solverStartedBeforeKill: true,
    attemptBefore: running.attempts,
    attemptAfter: stored.rows[0]!.attempt,
    leaseBefore: running.lease_token,
    leaseAfter: stored.rows[0]!.lease_token,
    operationsA: stored.rows[0]!.operations.length,
    operationsB: stored.rows[1]!.operations.length,
    aggregatedOperations: stored.rows.reduce((total, row) => total + row.operations.length, 0),
    uniqueResults: stored.rows.every(row => row.results === 1),
    planVersionsUnchanged: after.current_version === before.current_version,
    solverA: finalA.solver_status,
    solverB: finalB.solver_status,
  })
}
