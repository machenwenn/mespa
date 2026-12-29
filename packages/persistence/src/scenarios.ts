import {
  lireSimulationInput,
  SolutionVerification,
  type SimulationInput,
  type SolverStatus,
} from '@mespa/contracts'
import type { Pool, PoolClient } from 'pg'

import { controlerDroitScope, permissionsEffectivesScope } from './autorisations.js'
import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'
import { controlerDroit } from './planning.js'

export interface JobScenarioDto {
  jobId: string
  simulationId: string
  sectionId: string
  state: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'
  progress: null
  attempt: number
  createdAt: string
  updatedAt: string
  finishedAt: string | null
  elapsedSeconds: number
  budgetSeconds: number | null
  lastError: string | null
  correlationId: string
}

export interface SimulationScenarioSummary {
  simulationId: string
  sectionId: string
  cycle: 'DRAFT' | 'APPLIED' | 'DISCARDED' | 'STALE'
  label: string
  parentSimulationId: string | null
  authorId: string | null
  createdAt: string
  updatedAt: string
  job: JobScenarioDto
  solverStatus: SolverStatus | null
  verificationDecision: 'ACCEPTED' | 'REJECTED' | null
  referenceDate: string | null
  horizonSeconds: number | null
  selection: string[]
  profileId: string | null
  profileVersion: number | null
  planVersion: number | null
  planVersionId: string | null
  correlationId: string
}

export interface SimulationScenarioDetail extends SimulationScenarioSummary {
  input: SimulationInput | null
  inputError: string | null
  resultat: {
    solverStatus: SolverStatus
    payload: Record<string, unknown>
    verification: SolutionVerification | null
    metrics?: Record<string, unknown>
    createdAt: string
  } | null
  permissions: string[]
}

export interface ScenarioOptionsDto {
  serverTime: string
  planVersion: number
  workOrders: {
    id: string
    reference: string | null
    state: string
    dueAt: string | null
    urgency: boolean
    operationCount: number
  }[]
  resources: { id: string; code: string; slots: { slotId: string; label: string }[] }[]
  permissions: string[]
}

interface ScenarioRow {
  id: string
  section_id: string
  author_id: string | null
  input_id: string
  cycle: SimulationScenarioSummary['cycle']
  parent_simulation_id: string | null
  correlation_id: string | null
  label: string
  created_at: Date
  updated_at: Date
  input_payload: unknown
  job_id: string
  job_state: JobScenarioDto['state']
  attempt: number
  job_created_at: Date
  job_updated_at: Date
  job_finished_at: Date | null
  last_error: string | null
  solver_status: SolverStatus | null
  result_payload: unknown
  result_metrics: Record<string, unknown> | null
  result_created_at: Date | null
}

interface ScenarioCursor {
  createdAt: string
  id: string
}

const SCENARIO_COLUMNS = `
  s.id, s.section_id, s.author_id, s.input_id, s.cycle, s.parent_simulation_id,
  s.correlation_id, s.label, s.created_at, s.updated_at, si.payload AS input_payload,
  j.id AS job_id, j.state AS job_state, j.attempt, j.created_at AS job_created_at,
  j.updated_at AS job_updated_at, j.finished_at AS job_finished_at, j.last_error,
  sr.solver_status, sr.payload AS result_payload, sr.metrics AS result_metrics, sr.created_at AS result_created_at
`

const SCENARIO_JOINS = `
  FROM simulation s
  JOIN simulation_input si ON si.id = s.input_id
  JOIN LATERAL (
    SELECT * FROM job WHERE simulation_id = s.id ORDER BY created_at DESC, id DESC LIMIT 1
  ) j ON TRUE
  LEFT JOIN LATERAL (
    SELECT * FROM simulation_result WHERE job_id = j.id ORDER BY created_at DESC, id DESC LIMIT 1
  ) sr ON TRUE
`

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null
}

function encodeCursor(cursor: ScenarioCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')
}

function decodeCursor(value: string | undefined): ScenarioCursor | undefined {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<ScenarioCursor>
    if (typeof parsed.createdAt !== 'string' || !Number.isFinite(Date.parse(parsed.createdAt)) ||
      typeof parsed.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(parsed.id)) throw new Error('curseur')
    return { createdAt: new Date(parsed.createdAt).toISOString(), id: parsed.id }
  } catch {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'curseur de scénarios invalide')
  }
}

function inputSummary(row: ScenarioRow): {
  input: SimulationInput | null
  inputError: string | null
  referenceDate: string | null
  horizonSeconds: number | null
  selection: string[]
  profileId: string | null
  profileVersion: number | null
  planVersion: number | null
  planVersionId: string | null
  budgetSeconds: number | null
} {
  let input: SimulationInput | null = null
  let inputError: string | null = null
  try {
    input = lireSimulationInput(row.input_payload)
  } catch (error) {
    inputError = error instanceof Error ? error.message : 'photographie illisible'
  }
  const raw = record(row.input_payload)
  const section = input?.sections[0] ?? (Array.isArray(raw?.sections) ? record(raw.sections[0]) : null)
  const source = input?.sourceRevision ?? record(raw?.sourceRevision)
  const parameters = input?.parameters ?? record(raw?.parameters)
  const rawSelection = Array.isArray(raw?.selection) ? raw.selection.filter((id): id is string => typeof id === 'string') : []
  const referenceDate = input?.referenceDate ?? (typeof raw?.referenceDate === 'string' ? raw.referenceDate : null)
  const horizonSeconds = input?.horizonSeconds ?? (typeof raw?.horizonSeconds === 'number' ? raw.horizonSeconds : null)
  const profileId = input?.sections[0]?.profileId ?? (typeof section?.profileId === 'string' ? section.profileId : null)
  const profileVersion = input?.sections[0]?.profileVersion ?? (typeof section?.profileVersion === 'number' ? section.profileVersion : null)
  const planVersion = source && 'planVersion' in source && typeof source.planVersion === 'number' ? source.planVersion : null
  const planVersionId = source && 'planVersionId' in source && typeof source.planVersionId === 'string' ? source.planVersionId : null
  const budgetSeconds = parameters && 'timeBudgetSeconds' in parameters && typeof parameters.timeBudgetSeconds === 'number'
    ? parameters.timeBudgetSeconds
    : null
  return {
    input,
    inputError,
    referenceDate,
    horizonSeconds,
    selection: input ? [...(input.selection ?? input.workOrders.filter(order => order.selected !== false).map(order => order.id))].sort() : rawSelection.sort(),
    profileId,
    profileVersion,
    planVersion,
    planVersionId,
    budgetSeconds,
  }
}

function mapScenario(row: ScenarioRow, correlationId: string, now: Date): SimulationScenarioDetail {
  const input = inputSummary(row)
  const resultPayload = record(row.result_payload)
  const verification = resultPayload ? SolutionVerification.safeParse(resultPayload.verification) : null
  const verificationValue = verification?.success ? verification.data : null
  const finishedMs = row.job_finished_at?.getTime() ?? now.getTime()
  return {
    simulationId: row.id,
    sectionId: row.section_id,
    cycle: row.cycle,
    label: row.label,
    parentSimulationId: row.parent_simulation_id,
    authorId: row.author_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    job: {
      jobId: row.job_id,
      simulationId: row.id,
      sectionId: row.section_id,
      state: row.job_state,
      progress: null,
      attempt: row.attempt,
      createdAt: row.job_created_at.toISOString(),
      updatedAt: row.job_updated_at.toISOString(),
      finishedAt: iso(row.job_finished_at),
      elapsedSeconds: Math.max(0, Math.floor((finishedMs - row.job_created_at.getTime()) / 1000)),
      budgetSeconds: input.budgetSeconds,
      lastError: row.last_error,
      correlationId: row.correlation_id ?? correlationId,
    },
    solverStatus: row.solver_status,
    verificationDecision: verificationValue?.decision ?? null,
    referenceDate: input.referenceDate,
    horizonSeconds: input.horizonSeconds,
    selection: input.selection,
    profileId: input.profileId,
    profileVersion: input.profileVersion,
    planVersion: input.planVersion,
    planVersionId: input.planVersionId,
    correlationId: row.correlation_id ?? correlationId,
    input: input.input,
    inputError: input.inputError,
    resultat: row.solver_status && row.result_created_at ? {
      solverStatus: row.solver_status,
      payload: resultPayload ?? { resultatBrut: row.result_payload },
      verification: verificationValue,
      metrics: row.result_metrics ?? {},
      createdAt: row.result_created_at.toISOString(),
    } : null,
    permissions: [],
  }
}

async function scenarioRow(client: PoolClient, simulationId: string): Promise<ScenarioRow> {
  const result = await client.query<ScenarioRow>(
    `SELECT ${SCENARIO_COLUMNS} ${SCENARIO_JOINS} WHERE s.id = $1`,
    [simulationId],
  )
  const row = result.rows[0]
  if (!row) throw new ErreurCommandePlanning('NOT_FOUND', `simulation ${simulationId} introuvable`)
  return row
}

export async function listerScenariosSection(
  pool: Pool,
  input: { sectionId: string; acteurId: string; correlationId: string; limit?: number; cursor?: string; now?: Date },
): Promise<{ scenarios: SimulationScenarioSummary[]; nextCursor?: string }> {
  const cursor = decodeCursor(input.cursor)
  const limit = Math.min(50, Math.max(1, input.limit ?? 20))
  return enTransaction(pool, async client => {
    await controlerDroit(client, input.acteurId, 'aps.read', input.sectionId)
    const conditions = ['s.section_id = $1']
    const parameters: unknown[] = [input.sectionId]
    if (cursor) {
      parameters.push(cursor.createdAt, cursor.id)
      conditions.push(`(s.created_at, s.id) < ($${parameters.length - 1}::timestamptz, $${parameters.length}::uuid)`)
    }
    parameters.push(limit + 1)
    const result = await client.query<ScenarioRow>(
      `SELECT ${SCENARIO_COLUMNS} ${SCENARIO_JOINS}
       WHERE ${conditions.join(' AND ')}
       ORDER BY s.created_at DESC, s.id DESC LIMIT $${parameters.length}`,
      parameters,
    )
    const rows = result.rows.slice(0, limit)
    const now = input.now ?? new Date()
    const scenarios = rows.map(row => {
      const detail = mapScenario(row, input.correlationId, now)
      return {
        simulationId: detail.simulationId,
        sectionId: detail.sectionId,
        cycle: detail.cycle,
        label: detail.label,
        parentSimulationId: detail.parentSimulationId,
        authorId: detail.authorId,
        createdAt: detail.createdAt,
        updatedAt: detail.updatedAt,
        job: detail.job,
        solverStatus: detail.solverStatus,
        verificationDecision: detail.verificationDecision,
        referenceDate: detail.referenceDate,
        horizonSeconds: detail.horizonSeconds,
        selection: detail.selection,
        profileId: detail.profileId,
        profileVersion: detail.profileVersion,
        planVersion: detail.planVersion,
        planVersionId: detail.planVersionId,
        correlationId: detail.correlationId,
      }
    })
    const last = rows.at(-1)
    return {
      scenarios,
      nextCursor: result.rows.length > limit && last ? encodeCursor({ createdAt: last.created_at.toISOString(), id: last.id }) : undefined,
    }
  }, { isolationLevel: 'REPEATABLE READ' })
}

export async function lireScenarioDetail(
  pool: Pool,
  input: { simulationId: string; acteurId: string; correlationId: string; now?: Date },
): Promise<SimulationScenarioDetail> {
  return enTransaction(pool, async client => {
    const row = await scenarioRow(client, input.simulationId)
    await controlerDroit(client, input.acteurId, 'aps.read', row.section_id)
    const detail = mapScenario(row, input.correlationId, input.now ?? new Date())
    detail.permissions = await permissionsEffectivesScope(client, input.acteurId, { kind: 'section', refId: row.section_id })
    return detail
  }, { isolationLevel: 'REPEATABLE READ' })
}

export async function lireJobScenario(
  pool: Pool,
  input: { jobId: string; acteurId: string; correlationId: string; now?: Date },
): Promise<JobScenarioDto> {
  const simulationId = await enTransaction(pool, async client => {
    const result = await client.query<{ simulation_id: string }>('SELECT simulation_id FROM job WHERE id = $1', [input.jobId])
    const row = result.rows[0]
    if (!row) throw new ErreurCommandePlanning('NOT_FOUND', `job ${input.jobId} introuvable`)
    return row.simulation_id
  })
  return (await lireScenarioDetail(pool, { ...input, simulationId })).job
}

export async function lireOptionsScenario(
  pool: Pool,
  input: { sectionId: string; acteurId: string; now?: Date },
): Promise<ScenarioOptionsDto> {
  return enTransaction(pool, async client => {
    const scope = { kind: 'section' as const, refId: input.sectionId }
    await controlerDroitScope(client, input.acteurId, 'planning.read', scope)
    const permissions = await permissionsEffectivesScope(client, input.acteurId, scope)
    const section = await client.query('SELECT id FROM section WHERE id = $1', [input.sectionId])
    if (!section.rows[0]) throw new ErreurCommandePlanning('NOT_FOUND', `section ${input.sectionId} introuvable`)
    const current = await client.query<{ version: number }>(
      'SELECT version FROM plan_version WHERE section_id = $1 ORDER BY version DESC LIMIT 1',
      [input.sectionId],
    )
    const orders = permissions.includes('work-order.read') ? await client.query<{
      id: string
      reference: string | null
      state: string
      due_at: Date | null
      urgency: boolean
      operation_count: number
    }>(
      `SELECT w.id,
         (SELECT ref.number FROM work_order_external_ref ref
          WHERE ref.work_order_id = w.id ORDER BY ref.observed_at DESC, ref.id DESC LIMIT 1) AS reference,
         w.state, w.due_at, w.urgency_declared AS urgency,
         (SELECT count(*)::int FROM operation_identity i WHERE i.work_order_id = w.id) AS operation_count
       FROM work_order w
       WHERE w.section_id = $1 AND w.state IN ('RELEASED', 'IN_PROGRESS')
       ORDER BY w.created_at, w.id`,
      [input.sectionId],
    ) : { rows: [] }
    const resources = await client.query<{ id: string; code: string; slot_id: string; slot_label: string }>(
      `SELECT r.id, r.code, sl.id AS slot_id, sl.label AS slot_label
       FROM resource r JOIN resource_slot sl ON sl.resource_id = r.id
       WHERE r.section_id = $1 ORDER BY r.code, sl.label, sl.id`,
      [input.sectionId],
    )
    const resourceMap = new Map<string, ScenarioOptionsDto['resources'][number]>()
    for (const row of resources.rows) {
      const resource = resourceMap.get(row.id) ?? { id: row.id, code: row.code, slots: [] }
      resource.slots.push({ slotId: row.slot_id, label: row.slot_label })
      resourceMap.set(row.id, resource)
    }
    return {
      serverTime: (input.now ?? new Date()).toISOString(),
      planVersion: current.rows[0]?.version ?? 0,
      workOrders: orders.rows.map(row => ({
        id: row.id,
        reference: row.reference,
        state: row.state,
        dueAt: iso(row.due_at),
        urgency: row.urgency,
        operationCount: row.operation_count,
      })),
      resources: [...resourceMap.values()],
      permissions,
    }
  }, { isolationLevel: 'REPEATABLE READ' })
}
