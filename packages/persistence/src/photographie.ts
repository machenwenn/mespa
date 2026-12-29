import {
  CreateSimulation,
  ErreurSimulationInput,
  SIMULATION_SNAPSHOT_VERSION,
  SimulationInput,
  empreinteMetierSimulation,
  empreinteParametresSimulation,
  empreinteStockageSimulation,
  normaliserSimulationInput,
  validerSimulationInputCourante,
  type ScenarioDiff,
  type SimulationAccepted,
} from '@mespa/contracts'
import {
  calculerChargesOperations,
  fenetresOuvertes,
  fusionner,
  normalizeWindows,
  subtractWindow,
  VERSION_REGLE_CHARGE,
  verifyPersistedSolution,
  type CalendarException as CalendarExceptionDomaine,
  type ContextePlanification,
  type PhaseSeconds,
  type PlanOperation,
  type PlanSegment,
  type Window,
} from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { enTransaction } from './db.js'
import { diagnosticsOperationsNonEngageables } from './of.js'
import {
  appendAudit,
  controlerDroit,
  enregistrerRecu,
  ErreurCommandePlanning,
  tracerRefus,
  traduireErreurPg,
  verifierRecu,
  type SegmentEntree,
  type TraceRefus,
} from './planning.js'
import {
  creerJob,
  creerSimulation,
  enregistrerEntreeSimulation,
  lireEntreeSimulation,
  lireSimulation,
} from './simulations.js'

type CommandeCreateSimulation = CreateSimulation
type HypotheseCanonical = SimulationInput['parameters']['hypotheses'][number]
type OperationCanonical = SimulationInput['operations'][number]
type WorkOrderCanonical = SimulationInput['workOrders'][number]

export interface ConstructionPhotographie {
  sectionId: string
  acteurId: string
  correlationId: string
  referenceDate: Date
  horizonSeconds: number
  profileId: string
  workOrderIds?: string[]
  parameters: CommandeCreateSimulation['parameters']
  parentSimulationId?: string
  hypotheses: CommandeCreateSimulation['hypotheses']
  hypothesesCanonical?: HypotheseCanonical[]
  inputId?: string
}

export interface SoumissionSimulation {
  acteurId: string
  correlationId: string
  cleIdempotence: string
  commande: CommandeCreateSimulation
  referenceDate?: Date
}

export interface ResultatSoumissionSimulation extends SimulationAccepted {
  inputId: string
  revision: string
  businessFingerprint: string
  parametersFingerprint: string
  rejoue: boolean
  photographie?: SimulationInput
}

export interface PhotographieConstruite {
  input: SimulationInput
  businessFingerprint: string
  parametersFingerprint: string
  storageFingerprint: string
}

export interface SectionRow {
  id: string
  code: string
  site_id: string
  timezone: string
}

interface ProfileRow {
  id: string
  code: string
  version: number
  priorities: unknown
  objective: unknown
  frozen_until_seconds: number
  limited_until_seconds: number
}

interface OrderRow {
  id: string
  section_id: string
  state: WorkOrderCanonical['state']
  quantity: number
  unit: string
  due_at: Date | null
  created_at: Date
  urgency_declared: boolean
  urgency_motive: string | null
  urgency_author_id: string | null
  urgency_valid_until: Date | null
  urgency_weight: string | null
  snapshot_id: string | null
  routing_id: string | null
  routing_version: number | null
  version_calcul: string | null
  released_at: Date | null
}

interface OperationRow {
  operation_id: string
  work_order_id: string
  code: string
  position: number
  quantity_reference: string
  quantity_unit: string
  raw_time_seconds: string
  setup_seconds: string
  startup_seconds: string
  efficiency_ratio: string
  interruptible: boolean
  pause_rule: 'AUCUNE' | 'PAUSES_EXCLUES'
  setup_key: string | null
  version_calcul: string
  operation_state: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED'
  state_remaining_seconds: number | null
  started_at: Date | null
  completed_at: Date | null
  state_updated_at: Date | null
  progress_quantity: string | null
  progress_remaining_seconds: number | null
  progress_at: Date | null
  completed_phases: string[] | null
  occupied: boolean | null
  occupancy_certain: boolean | null
  progress_work_started_at: Date | null
  open_windows: unknown
}

export interface ResourceRow {
  id: string
  section_id: string
  code: string
  slot_id: string
  slot_label: string
  initial_setup_key: string | null
}

interface AssignmentRow {
  id: string
  calendar_id: string
  calendar_label: string
  site_id: string
  resource_id: string | null
  pool_id: string | null
  cycle_id: string
  cycle_label: string
  from_at: Date
  to_at: Date
  shift_id: string | null
  days_of_week: number[] | null
  start_local: string | null
  end_local: string | null
}

interface CyclePhotographie {
  id: string
  label: string
  shifts: {
    id: string
    daysOfWeek: number[]
    startLocal: string
    endLocal: string
  }[]
}

function iso(valeur: Date | string): string {
  return new Date(valeur).toISOString()
}

function invalid(message: string): never {
  throw new ErreurCommandePlanning('INVALID_CONTENT', message)
}

function conflict(message: string): never {
  throw new ErreurCommandePlanning('CONFLICT', message)
}

export function validerPhotographieCommandable(payload: unknown): SimulationInput {
  try {
    return validerSimulationInputCourante(payload)
  } catch (erreur) {
    if (erreur instanceof ErreurSimulationInput) {
      throw new ErreurCommandePlanning(
        erreur.code === 'snapshot-version-stale' ? 'VERSION_STALE' : 'INVALID_CONTENT',
        erreur.message,
      )
    }
    throw erreur
  }
}

function dateOptional(valeur: Date | null): string | undefined {
  return valeur ? iso(valeur) : undefined
}

function numero(valeur: string | number): number {
  const resultat = Number(valeur)
  if (!Number.isFinite(resultat)) invalid(`valeur numérique invalide : ${String(valeur)}`)
  return resultat
}

async function lireSectionEtProfil(client: PoolClient, input: ConstructionPhotographie): Promise<{ section: SectionRow; profile: ProfileRow }> {
  const sectionResult = await client.query<SectionRow>(
    `SELECT sec.id, sec.code, sec.site_id, s.timezone
     FROM section sec JOIN site s ON s.id = sec.site_id WHERE sec.id = $1`,
    [input.sectionId],
  )
  const section = sectionResult.rows[0]
  if (!section) throw new ErreurCommandePlanning('NOT_FOUND', `section ${input.sectionId} introuvable`)
  const profileResult = await client.query<ProfileRow>(
    `SELECT id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
     FROM scheduling_profile WHERE id = $1 AND section_id = $2`,
    [input.profileId, input.sectionId],
  )
  const profile = profileResult.rows[0]
  if (!profile) invalid('profil absent ou étranger à la section')
  return { section, profile }
}

async function lireOrders(client: PoolClient, sectionId: string): Promise<OrderRow[]> {
  const result = await client.query<OrderRow>(
    `SELECT w.id, w.section_id, w.state, w.quantity::float8 AS quantity, w.unit, w.due_at, w.created_at,
            w.urgency_declared, w.urgency_motive, w.urgency_author_id, w.urgency_valid_until,
            w.urgency_weight::text AS urgency_weight,
            s.id AS snapshot_id, s.routing_id, s.gamme_version AS routing_version,
            s.version_calcul, s.created_at AS released_at
     FROM work_order w
     LEFT JOIN work_order_snapshot s ON s.work_order_id = w.id
     WHERE w.section_id = $1 AND w.state IN ('RELEASED', 'IN_PROGRESS')
     ORDER BY w.id`,
    [sectionId],
  )
  return result.rows
}

async function lireExternalRefs(client: PoolClient, orderIds: string[]): Promise<Map<string, WorkOrderCanonical['externalRef']>> {
  const refs = new Map<string, WorkOrderCanonical['externalRef']>()
  if (orderIds.length === 0) return refs
  const result = await client.query<{
    work_order_id: string
    source: string
    number: string
    sequence: string | null
    observed_at: Date
  }>(
    `SELECT work_order_id, source, number, sequence, observed_at
     FROM work_order_external_ref
     WHERE work_order_id = ANY($1::uuid[]) AND active
     ORDER BY work_order_id, observed_at DESC, id DESC`,
    [orderIds],
  )
  for (const row of result.rows) {
    if (refs.has(row.work_order_id)) continue
    refs.set(row.work_order_id, {
      source: row.source,
      number: row.number,
      sequence: row.sequence ?? undefined,
      observedAt: iso(row.observed_at),
    })
  }
  return refs
}

async function lireOperations(client: PoolClient, sectionId: string): Promise<OperationRow[]> {
  const result = await client.query<OperationRow>(
    `SELECT o.operation_id, o.work_order_id, o.code, o.position,
            o.quantity_reference::text, o.quantity_unit, o.raw_time_seconds::text,
            o.setup_seconds::text, o.startup_seconds::text, o.efficiency_ratio::text,
            o.interruptible, o.pause_rule, o.setup_key, o.version_calcul,
            COALESCE(os.state, 'PENDING') AS operation_state,
            os.remaining_seconds AS state_remaining_seconds,
            os.started_at, os.completed_at, os.updated_at AS state_updated_at,
            p.quantity_conforme::text AS progress_quantity,
            p.reste_a_faire AS progress_remaining_seconds, p.at AS progress_at,
            p.completed_phases, p.occupied, p.occupancy_certain,
            p.work_started_at AS progress_work_started_at, p.open_windows
     FROM work_order_operation o
     JOIN work_order w ON w.id = o.work_order_id
     LEFT JOIN work_order_operation_state os ON os.operation_id = o.operation_id
     LEFT JOIN LATERAL (
       SELECT pr.* FROM work_order_progress pr
       WHERE pr.operation_id = o.operation_id
       ORDER BY pr.at DESC, pr.id DESC LIMIT 1
     ) p ON TRUE
     WHERE w.section_id = $1 AND w.state IN ('RELEASED', 'IN_PROGRESS')
     ORDER BY o.operation_id`,
    [sectionId],
  )
  return result.rows
}

async function lireOperationLinks(client: PoolClient, operationIds: string[]) {
  if (operationIds.length === 0) return { slots: [], workforce: [], predecessors: [] }
  const slots = await client.query<{ operation_id: string; slot_id: string }>(
    'SELECT operation_id, slot_id FROM work_order_operation_slot WHERE operation_id = ANY($1::uuid[]) ORDER BY operation_id, slot_id',
    [operationIds],
  )
  const workforce = await client.query<{ operation_id: string; pool_id: string; setup_count: number; startup_count: number; run_count: number }>(
    `SELECT operation_id, pool_id, setup_count, startup_count, run_count
     FROM work_order_operation_workforce WHERE operation_id = ANY($1::uuid[])
     ORDER BY operation_id, pool_id`,
    [operationIds],
  )
  const predecessors = await client.query<{
    operation_id: string
    predecessor_operation_id: string
    delay_seconds: number
    max_delay_seconds: number | null
    completed_at: Date | null
  }>(
    `SELECT link.operation_id, link.predecessor_operation_id, link.delay_seconds,
            link.max_delay_seconds, pred.completed_at
     FROM work_order_operation_predecessor link
     LEFT JOIN work_order_operation_state pred ON pred.operation_id = link.predecessor_operation_id
     WHERE link.operation_id = ANY($1::uuid[])
     ORDER BY link.operation_id, link.predecessor_operation_id`,
    [operationIds],
  )
  return { slots: slots.rows, workforce: workforce.rows, predecessors: predecessors.rows }
}

export async function lireResources(client: PoolClient, sectionId: string): Promise<ResourceRow[]> {
  const result = await client.query<ResourceRow>(
    `SELECT r.id, r.section_id, r.code, sl.id AS slot_id, sl.label AS slot_label, sl.initial_setup_key
     FROM resource r JOIN resource_slot sl ON sl.resource_id = r.id
     WHERE r.section_id = $1 ORDER BY r.id, sl.id`,
    [sectionId],
  )
  return result.rows
}

export async function lireCalendriers(
  client: PoolClient,
  section: SectionRow,
  resources: ResourceRow[],
  referenceMs: number,
  horizonSeconds: number,
): Promise<{ calendars: SimulationInput['calendars']; windows: Map<string, Window[]> }> {
  const resourceIds = resources.map(resource => resource.id)
  const windows = new Map<string, Window[]>(resources.map(resource => [resource.slot_id, []]))
  const finMs = referenceMs + horizonSeconds * 1000
  const assignmentsResult = await client.query<AssignmentRow>(
    `SELECT a.id, a.calendar_id, c.label AS calendar_label, c.site_id,
            a.resource_id, a.pool_id, a.cycle_id, cyc.label AS cycle_label,
            a.from_at, a.to_at, sh.id AS shift_id, sh.days_of_week, sh.start_local, sh.end_local
     FROM calendar_assignment a
     JOIN calendar c ON c.id = a.calendar_id
     JOIN calendar_cycle cyc ON cyc.id = a.cycle_id
     LEFT JOIN calendar_shift sh ON sh.cycle_id = cyc.id
     WHERE (
       a.resource_id = ANY($1::uuid[])
       OR a.pool_id IN (
         SELECT wp.id FROM workforce_pool wp
         WHERE wp.section_id = $4 OR EXISTS (
           SELECT 1 FROM workforce_pool_section wps WHERE wps.pool_id = wp.id AND wps.section_id = $4
         )
       )
     ) AND a.from_at < $3 AND a.to_at > $2
     ORDER BY a.calendar_id, a.id, sh.id`,
    [resourceIds, new Date(referenceMs), new Date(finMs), section.id],
  )
  const calendarIds = [...new Set(assignmentsResult.rows.map(row => row.calendar_id))]
  const exceptionsResult = calendarIds.length === 0
    ? { rows: [] as { id: string; calendar_id: string; kind: 'closure' | 'maintenance'; start_at: Date; end_at: Date; label: string }[] }
    : await client.query<{ id: string; calendar_id: string; kind: 'closure' | 'maintenance'; start_at: Date; end_at: Date; label: string }>(
        `SELECT id, calendar_id, kind, start_at, end_at, label FROM calendar_exception
         WHERE calendar_id = ANY($1::uuid[]) AND start_at < $3 AND end_at > $2
         ORDER BY calendar_id, id`,
        [calendarIds, new Date(referenceMs), new Date(finMs)],
      )

  const calendars = new Map<string, SimulationInput['calendars'][number]>()
  const cycles = new Map<string, CyclePhotographie>()
  for (const row of assignmentsResult.rows) {
    const calendar = calendars.get(row.calendar_id) ?? {
      id: row.calendar_id,
      siteId: row.site_id,
      label: row.calendar_label,
      assignments: [],
      cycles: [],
      exceptions: [],
    }
    calendars.set(row.calendar_id, calendar)
    if (!calendar.assignments.some(assignment => assignment.id === row.id)) {
      calendar.assignments.push({
        id: row.id,
        calendarId: row.calendar_id,
        resourceId: row.resource_id ?? undefined,
        poolId: row.pool_id ?? undefined,
        cycleId: row.cycle_id,
        from: iso(row.from_at),
        to: iso(row.to_at),
      })
    }
    const cycle = cycles.get(row.cycle_id) ?? { id: row.cycle_id, label: row.cycle_label, shifts: [] }
    if (row.shift_id && !cycle.shifts.some(shift => shift.id === row.shift_id)) {
      if (!row.days_of_week || !row.start_local || !row.end_local) {
        invalid(`horaire incomplet pour le quart ${row.shift_id}`)
      }
      cycle.shifts.push({
        id: row.shift_id,
        daysOfWeek: row.days_of_week,
        startLocal: row.start_local,
        endLocal: row.end_local,
      })
    }
    cycles.set(row.cycle_id, cycle)
  }
  for (const calendar of calendars.values()) {
    calendar.cycles = [...cycles.values()]
      .filter(cycle => calendar.assignments.some(assignment => assignment.cycleId === cycle.id))
      .map(cycle => ({
        id: cycle.id,
        label: cycle.label,
        shifts: cycle.shifts,
      }))
    calendar.exceptions = exceptionsResult.rows
      .filter(exception => exception.calendar_id === calendar.id)
      .map(exception => ({
        id: exception.id,
        kind: exception.kind,
        startAt: iso(exception.start_at),
        endAt: iso(exception.end_at),
        label: exception.label,
      }))
  }

  for (const resource of resources) {
    const ouvertures: Window[] = []
    for (const assignment of assignmentsResult.rows.filter(row => row.resource_id === resource.id)) {
      const cycle = cycles.get(assignment.cycle_id)
      if (!cycle || cycle.shifts.length === 0) invalid(`cycle ${assignment.cycle_id} sans horaire`)
      const exceptions: CalendarExceptionDomaine[] = exceptionsResult.rows
        .filter(exception => exception.calendar_id === assignment.calendar_id)
        .map(exception => ({
          id: exception.id,
          kind: exception.kind,
          startUtcMs: exception.start_at.getTime(),
          endUtcMs: exception.end_at.getTime(),
        }))
      ouvertures.push(...fenetresOuvertes(
        section.timezone,
        cycle,
        exceptions,
        Math.max(referenceMs, assignment.from_at.getTime()),
        Math.min(finMs, assignment.to_at.getTime()),
      ))
    }
    windows.set(resource.slot_id, fusionner(ouvertures))
  }
  return { calendars: [...calendars.values()], windows }
}

export async function lirePools(
  client: PoolClient,
  section: SectionRow,
  calendars: SimulationInput['calendars'],
  referenceMs: number,
  horizonSeconds: number,
): Promise<SimulationInput['workforcePools']> {
  const finMs = referenceMs + horizonSeconds * 1000
  const result = await client.query<{
    id: string
    section_id: string
    code: string
    start_at: Date | null
    end_at: Date | null
    headcount: number | null
  }>(
    `SELECT wp.id, wp.section_id, wp.code, sw.start_at, sw.end_at, sw.headcount
     FROM workforce_pool wp
     LEFT JOIN staffing_window sw ON sw.pool_id = wp.id AND sw.start_at < $3 AND sw.end_at > $2
     WHERE wp.section_id = $1 OR EXISTS (
       SELECT 1 FROM workforce_pool_section wps WHERE wps.pool_id = wp.id AND wps.section_id = $1
     )
     ORDER BY wp.id, sw.start_at, sw.id`,
    [section.id, new Date(referenceMs), new Date(finMs)],
  )
  const pools = new Map<string, {
    input: SimulationInput['workforcePools'][number]
    capacities: { startUtcMs: number; endUtcMs: number; headcount: number }[]
  }>()
  for (const row of result.rows) {
    const entry = pools.get(row.id) ?? {
      input: { id: row.id, sectionId: row.section_id, code: row.code, windows: [] },
      capacities: [],
    }
    if (row.start_at && row.end_at && row.headcount !== null) {
      if (!Number.isSafeInteger(row.headcount) || row.headcount < 0 || row.end_at.getTime() <= row.start_at.getTime()) {
        invalid(`plage d’effectif invalide pour ${row.id}`)
      }
      const startUtcMs = Math.max(referenceMs, row.start_at.getTime())
      const endUtcMs = Math.min(finMs, row.end_at.getTime())
      if (endUtcMs > startUtcMs) entry.capacities.push({ startUtcMs, endUtcMs, headcount: row.headcount })
    }
    pools.set(row.id, entry)
  }
  return [...pools.values()].sort((a, b) => a.input.id.localeCompare(b.input.id)).map(entry => {
    const capacities = entry.capacities.sort((a, b) => a.startUtcMs - b.startUtcMs || a.endUtcMs - b.endUtcMs)
    for (let index = 1; index < capacities.length; index += 1) {
      if (capacities[index]!.startUtcMs < capacities[index - 1]!.endUtcMs) {
        invalid(`chevauchement ambigu des plages d’effectif pour ${entry.input.id}`)
      }
    }
    const assignments = calendars.flatMap(calendar => calendar.assignments
      .filter(assignment => assignment.poolId === entry.input.id)
      .map(assignment => ({ calendar, assignment })))
      .sort((a, b) => Date.parse(a.assignment.from) - Date.parse(b.assignment.from))
    for (let index = 1; index < assignments.length; index += 1) {
      if (Date.parse(assignments[index]!.assignment.from) < Date.parse(assignments[index - 1]!.assignment.to)) {
        invalid(`affectations de personnel chevauchantes pour ${entry.input.id}`)
      }
    }
    if (assignments.length === 0) {
      entry.input.windows = capacities.map(window => ({
        from: new Date(window.startUtcMs).toISOString(),
        to: new Date(window.endUtcMs).toISOString(),
        headcount: window.headcount,
      }))
      return entry.input
    }
    const openWindows: Window[] = []
    for (const { calendar, assignment } of assignments) {
      const cycle = calendar.cycles.find(candidate => candidate.id === assignment.cycleId)
      if (!cycle || cycle.shifts.length === 0) invalid(`cycle ${assignment.cycleId} sans horaire`)
      const exceptions: CalendarExceptionDomaine[] = calendar.exceptions.map(exception => ({
        id: exception.id,
        kind: exception.kind,
        startUtcMs: Date.parse(exception.startAt),
        endUtcMs: Date.parse(exception.endAt),
      }))
      openWindows.push(...fenetresOuvertes(
        section.timezone,
        cycle,
        exceptions,
        Math.max(referenceMs, Date.parse(assignment.from)),
        Math.min(finMs, Date.parse(assignment.to)),
      ))
    }
    const opened = fusionner(openWindows)
    const resolved: { startUtcMs: number; endUtcMs: number; headcount: number }[] = []
    for (const capacity of capacities) {
      for (const window of opened) {
        const startUtcMs = Math.max(capacity.startUtcMs, window.startUtcMs)
        const endUtcMs = Math.min(capacity.endUtcMs, window.endUtcMs)
        if (endUtcMs > startUtcMs) resolved.push({ startUtcMs, endUtcMs, headcount: capacity.headcount })
      }
    }
    resolved.sort((a, b) => a.startUtcMs - b.startUtcMs || a.endUtcMs - b.endUtcMs)
    const merged: typeof resolved = []
    for (const window of resolved) {
      const previous = merged[merged.length - 1]
      if (previous && previous.headcount === window.headcount && window.startUtcMs === previous.endUtcMs) {
        previous.endUtcMs = window.endUtcMs
      } else {
        merged.push({ ...window })
      }
    }
    entry.input.windows = merged.map(window => ({
      from: new Date(window.startUtcMs).toISOString(),
      to: new Date(window.endUtcMs).toISOString(),
      headcount: window.headcount,
    }))
    return entry.input
  })
}

async function lirePlan(
  client: PoolClient,
  sectionId: string,
  referenceMs: number,
  horizonSeconds: number,
): Promise<{ sourceRevision: SimulationInput['sourceRevision']; planVersions: SimulationInput['planVersions']; activeSegments: NonNullable<SimulationInput['activeSegments']>; locks: SimulationInput['locks'] }> {
  const finMs = referenceMs + horizonSeconds * 1000
  const versionResult = await client.query<{ id: string; version: number }>(
    'SELECT id, version FROM plan_version WHERE section_id = $1 ORDER BY version DESC LIMIT 1',
    [sectionId],
  )
  const version = versionResult.rows[0]
  const versionSegments = version
    ? await client.query<{ operation_id: string; order_id: string; slot_id: string; start_at: Date; end_at: Date; phases: PhaseSeconds | null }>(
        `SELECT ps.operation_id, i.work_order_id AS order_id, ps.slot_id, ps.start_at, ps.end_at, ps.phases
         FROM plan_segment ps JOIN operation_identity i ON i.id = ps.operation_id
         WHERE ps.version_id = $1 AND ps.start_at < $3 AND ps.end_at > $2
         ORDER BY ps.operation_id, ps.start_at, ps.slot_id`,
        [version.id, new Date(referenceMs), new Date(finMs)],
      )
    : { rows: [] as { operation_id: string; order_id: string; slot_id: string; start_at: Date; end_at: Date; phases: PhaseSeconds | null }[] }
  const activeResult = await client.query<{ operation_id: string; order_id: string; slot_id: string; start_at: Date; end_at: Date; phases: PhaseSeconds | null }>(
    `SELECT psa.operation_id, i.work_order_id AS order_id, psa.slot_id, psa.start_at, psa.end_at, psa.phases
     FROM plan_segment_active psa JOIN operation_identity i ON i.id = psa.operation_id
     WHERE psa.section_id = $1 AND psa.start_at < $3 AND psa.end_at > $2
     ORDER BY psa.operation_id, psa.start_at, psa.slot_id`,
    [sectionId, new Date(referenceMs), new Date(finMs)],
  )
  const locksResult = await client.query<{
    id: string
    operation_id: string
    slot_id: string | null
    start_at: Date
    end_at: Date
    motive: string
    author_id: string
    created_at: Date
    version: number
  }>(
    `SELECT l.id, l.operation_id, l.slot_id, l.start_at, l.end_at, l.motive,
            l.author_id, l.created_at, pv.version
     FROM manual_lock l JOIN plan_version pv ON pv.id = l.plan_version_id
     WHERE l.section_id = $1 AND l.removed_at IS NULL AND l.start_at < $3 AND l.end_at > $2
     ORDER BY l.id`,
    [sectionId, new Date(referenceMs), new Date(finMs)],
  )
  const mapSegment = (row: { operation_id: string; order_id: string | null; slot_id: string; start_at: Date; end_at: Date; phases: PhaseSeconds | null }) => ({
    operationId: row.operation_id,
    orderId: row.order_id ?? undefined,
    sectionId,
    slotId: row.slot_id,
    startAt: iso(row.start_at),
    endAt: iso(row.end_at),
    phases: row.phases ?? undefined,
  })
  return {
    sourceRevision: { planVersion: version?.version ?? 0, planVersionId: version?.id ?? null },
    planVersions: version ? [{
      id: version.id,
      version: version.version,
      segments: versionSegments.rows.map(mapSegment),
    }] : [],
    activeSegments: activeResult.rows.map(mapSegment),
    locks: locksResult.rows.map(row => ({
      id: row.id,
      operationId: row.operation_id,
      slotId: row.slot_id ?? undefined,
      startAt: iso(row.start_at),
      endAt: iso(row.end_at),
      reason: row.motive,
      authorId: row.author_id,
      createdAt: iso(row.created_at),
      planVersion: row.version,
    })),
  }
}

async function lireExternalCommitments(
  client: PoolClient,
  sectionId: string,
  referenceMs: number,
  horizonSeconds: number,
): Promise<NonNullable<SimulationInput['externalCommitments']>> {
  const finMs = referenceMs + horizonSeconds * 1000
  const result = await client.query<{
    section_id: string
    operation_id: string
    order_id: string
    slot_id: string
    resource_id: string
    start_at: Date
    end_at: Date
    phases: PhaseSeconds | null
    pool_ids: string[]
    setup_key: string | null
    setup_seconds: string
    interruptible: boolean
    pause_rule: 'AUCUNE' | 'PAUSES_EXCLUES'
    operation_state: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED'
    created_at: Date
    eligible_slot_ids: string[]
    workforce: unknown
  }>(
    `SELECT sec.id AS section_id, i.id AS operation_id, i.work_order_id AS order_id,
            psa.slot_id, sl.resource_id, psa.start_at, psa.end_at, psa.phases,
            o.setup_key, o.setup_seconds::text, o.interruptible, o.pause_rule,
            COALESCE(os.state, 'PENDING') AS operation_state, w.created_at,
            ARRAY(SELECT wos.slot_id FROM work_order_operation_slot wos WHERE wos.operation_id = i.id ORDER BY wos.slot_id) AS eligible_slot_ids,
            (SELECT json_agg(json_build_object(
              'poolId', wof.pool_id, 'setup', wof.setup_count, 'startup', wof.startup_count, 'run', wof.run_count
            ) ORDER BY wof.pool_id) FROM work_order_operation_workforce wof WHERE wof.operation_id = i.id) AS workforce,
            ARRAY(
              SELECT DISTINCT wof.pool_id FROM work_order_operation_workforce wof
              JOIN workforce_pool wp ON wp.id = wof.pool_id
              WHERE wof.operation_id = i.id AND (
                wp.section_id = $1 OR EXISTS (
                  SELECT 1 FROM workforce_pool_section wps
                  WHERE wps.pool_id = wp.id AND wps.section_id = $1
                )
              )
            ) AS pool_ids
     FROM plan_segment_active psa
     JOIN resource_slot sl ON sl.id = psa.slot_id
     JOIN operation_identity i ON i.id = psa.operation_id
     JOIN work_order w ON w.id = i.work_order_id
     JOIN work_order_operation o ON o.operation_id = i.id
     LEFT JOIN work_order_operation_state os ON os.operation_id = i.id
     JOIN section sec ON sec.id = i.section_id
     WHERE sec.id <> $1 AND psa.start_at < $3 AND psa.end_at > $2
       AND EXISTS (
         SELECT 1 FROM work_order_operation_workforce wof
         JOIN workforce_pool wp ON wp.id = wof.pool_id
         WHERE wof.operation_id = i.id AND (
           wp.section_id = $1 OR EXISTS (
             SELECT 1 FROM workforce_pool_section wps
             WHERE wps.pool_id = wp.id AND wps.section_id = $1
           )
         )
       )
     ORDER BY sec.id, i.id, psa.start_at, psa.slot_id`,
    [sectionId, new Date(referenceMs), new Date(finMs)],
  )
  return result.rows.map(row => {
    const durationSeconds = (row.end_at.getTime() - row.start_at.getTime()) / 1000
    if (!Number.isInteger(durationSeconds) || durationSeconds <= 0) invalid(`segment externe ${row.operation_id} invalide`)
    const workforce = row.workforce as SimulationInput['operations'][number]['workforceNeeds']
    return {
      sectionId: row.section_id,
      operationId: row.operation_id,
      orderId: row.order_id,
      slotId: row.slot_id,
      resourceId: row.resource_id,
      poolIds: row.pool_ids,
      startAt: iso(row.start_at),
      endAt: iso(row.end_at),
      durationSeconds,
      workforceNeeds: workforce.filter(besoin => row.pool_ids.includes(besoin.poolId)),
      phases: row.phases ?? undefined,
      setupKey: row.setup_key ?? undefined,
      setupSeconds: numero(row.setup_seconds),
      interruptible: row.interruptible,
      pauseRule: row.pause_rule,
      eligibleSlotIds: row.eligible_slot_ids,
      started: row.operation_state !== 'PENDING',
      createdAt: iso(row.created_at),
    }
  })
}

async function completerExternalCommitments(
  client: PoolClient,
  acteurId: string,
  commitments: NonNullable<SimulationInput['externalCommitments']>,
  referenceMs: number,
  horizonSeconds: number,
): Promise<NonNullable<SimulationInput['externalCommitments']>> {
  const result = [...commitments]
  const sectionIds = [...new Set(result.map(commitment => commitment.sectionId))]
  for (const sectionId of sectionIds) {
    await controlerDroit(client, acteurId, 'planning.read', sectionId)
    const sectionResult = await client.query<SectionRow>(
      `SELECT sec.id, sec.code, sec.site_id, s.timezone
       FROM section sec JOIN site s ON s.id = sec.site_id WHERE sec.id = $1`,
      [sectionId],
    )
    const section = sectionResult.rows[0]
    if (!section) throw new ErreurCommandePlanning('NOT_FOUND', `section externe ${sectionId} introuvable`)
    const resources = await lireResources(client, sectionId)
    const { windows } = await lireCalendriers(client, section, resources, referenceMs, horizonSeconds)
    for (const commitment of result.filter(candidate => candidate.sectionId === sectionId)) {
      commitment.windows = (windows.get(commitment.slotId!) ?? []).map(window => ({
        from: new Date(window.startUtcMs).toISOString(),
        to: new Date(window.endUtcMs).toISOString(),
      }))
    }
  }
  return result
}

async function lireExternalBounds(client: PoolClient, operationIds: string[]): Promise<NonNullable<SimulationInput['externalBounds']>> {
  if (operationIds.length === 0) return []
  const result = await client.query<{
    id: string
    operation_id: string
    predecessor_operation_id: string | null
    source: string
    min_delay_seconds: number
    max_delay_seconds: number | null
    completed_at: Date | null
  }>(
    `SELECT id, operation_id, predecessor_operation_id, source, min_delay_seconds, max_delay_seconds, completed_at
     FROM operation_external_bound WHERE operation_id = ANY($1::uuid[]) ORDER BY id`,
    [operationIds],
  )
  return result.rows.map(row => ({
    id: row.id,
    operationId: row.operation_id,
    predecessorOperationId: row.predecessor_operation_id ?? undefined,
    source: row.source,
    minDelaySeconds: row.min_delay_seconds,
    maxDelaySeconds: row.max_delay_seconds ?? undefined,
    completedAt: dateOptional(row.completed_at),
  }))
}

function windowsProgress(row: OperationRow, slotWindows: Map<string, Window[]>, links: Awaited<ReturnType<typeof lireOperationLinks>>, referenceMs: number): { from: string; to: string }[] | undefined {
  if (row.open_windows !== null && row.open_windows !== undefined) {
    if (!Array.isArray(row.open_windows)) invalid(`fenêtres d’avancement invalides pour ${row.operation_id}`)
    return row.open_windows.map(value => {
      const window = value as { from?: unknown; to?: unknown }
      if (typeof window.from !== 'string' || typeof window.to !== 'string') invalid(`fenêtre d’avancement invalide pour ${row.operation_id}`)
      return { from: iso(window.from), to: iso(window.to) }
    })
  }
  const startedAt = row.progress_work_started_at ?? row.started_at
  if (!startedAt) return undefined
  const slotIds = links.slots.filter(slot => slot.operation_id === row.operation_id).map(slot => slot.slot_id)
  const windows = fusionner(slotIds.flatMap(slotId => slotWindows.get(slotId) ?? []))
  return windows
    .map(window => ({
      from: new Date(Math.max(window.startUtcMs, startedAt.getTime())),
      to: new Date(Math.min(window.endUtcMs, referenceMs)),
    }))
    .filter(window => window.to.getTime() > window.from.getTime())
    .map(window => ({ from: window.from.toISOString(), to: window.to.toISOString() }))
}

function canonicalHypotheses(input: ConstructionPhotographie): HypotheseCanonical[] {
  return input.hypothesesCanonical ?? input.hypotheses.map(hypothesis => ({ id: crypto.randomUUID(), ...hypothesis }))
}

function validerHypotheses(
  input: ConstructionPhotographie,
  hypotheses: HypotheseCanonical[],
  orders: OrderRow[],
  resources: ResourceRow[],
  referenceMs: number,
): void {
  const orderIds = new Set(orders.map(order => order.id))
  const resourceIds = new Set(resources.map(resource => resource.id))
  const finMs = referenceMs + input.horizonSeconds * 1000
  for (const hypothesis of hypotheses) {
    if (hypothesis.kind === 'breakdown' || hypothesis.kind === 'overtime') {
      if (!hypothesis.resourceId || !resourceIds.has(hypothesis.resourceId)) invalid('ressource d’hypothèse absente ou hors périmètre')
      if (!hypothesis.startAt || !hypothesis.endAt) invalid('bornes temporelles requises pour cette hypothèse')
      const start = Date.parse(hypothesis.startAt)
      const end = Date.parse(hypothesis.endAt)
      if (end <= start || start < referenceMs || end > finMs) invalid('bornes de l’hypothèse hors horizon ou inversées')
    } else if (hypothesis.kind === 'urgency') {
      if (!hypothesis.workOrderId || !orderIds.has(hypothesis.workOrderId)) invalid('OF d’urgence absent ou hors périmètre')
      if (input.workOrderIds && !input.workOrderIds.includes(hypothesis.workOrderId)) invalid('OF d’urgence hors sélection')
      if (!hypothesis.weight) invalid('poids d’urgence requis')
      if (hypothesis.validUntil && Date.parse(hypothesis.validUntil) <= referenceMs) invalid('validité d’urgence déjà expirée')
    } else {
      invalid('type d’hypothèse non accepté pour une nouvelle commande')
    }
  }
}

function construireScenarioDiff(
  input: SimulationInput,
  hypotheses: HypotheseCanonical[],
  baseBusinessFingerprint: string,
): ScenarioDiff {
  const changes: ScenarioDiff['changes'] = hypotheses.map(hypothesis => {
    if (hypothesis.kind === 'urgency') {
      const order = input.workOrders.find(candidate => candidate.id === hypothesis.workOrderId)
      return {
        path: `/workOrders/${hypothesis.workOrderId}/urgency`,
        before: order?.urgency ?? { declared: false },
        after: {
          declared: true,
          motive: hypothesis.label,
          validUntil: hypothesis.validUntil,
          weight: hypothesis.weight,
        },
      }
    }
    const resource = input.resources.find(candidate => candidate.id === hypothesis.resourceId)
    if (hypothesis.kind === 'breakdown') {
      const calendarIds = new Set(input.calendars
        .filter(calendar => calendar.assignments.some(assignment => assignment.resourceId === hypothesis.resourceId))
        .map(calendar => calendar.id))
      const before = input.calendars
        .filter(calendar => calendarIds.has(calendar.id))
        .flatMap(calendar => calendar.exceptions)
        .filter(exception => exception.startAt < hypothesis.endAt! && exception.endAt > hypothesis.startAt!)
      return {
        path: `/resources/${hypothesis.resourceId}/calendarExceptions`,
        before,
        after: [...before, {
          id: hypothesis.id,
          kind: 'maintenance',
          startAt: hypothesis.startAt,
          endAt: hypothesis.endAt,
          label: hypothesis.label,
        }],
      }
    }
    const before = resource?.slots.flatMap(slot => slot.windows ?? []) ?? []
    return {
      path: `/resources/${hypothesis.resourceId}/windows`,
      before,
      after: [...before, { from: hypothesis.startAt, to: hypothesis.endAt }],
    }
  })
  return { baseBusinessFingerprint, changes }
}

export async function construirePhotographieDansTransaction(
  client: PoolClient,
  construction: ConstructionPhotographie,
): Promise<PhotographieConstruite> {
  const referenceMs = construction.referenceDate.getTime()
  if (!Number.isFinite(referenceMs)) invalid('date de référence invalide')
  const { section, profile } = await lireSectionEtProfil(client, construction)
  const orderRows = await lireOrders(client, construction.sectionId)
  const orderIds = orderRows.map(order => order.id)
  if (construction.workOrderIds) {
    const disponibles = new Set(orderIds)
    if (construction.workOrderIds.some(orderId => !disponibles.has(orderId))) {
      invalid('sélection d’OF absente, non libérée ou hors section')
    }
  }
  for (const order of orderRows) {
    if (!order.snapshot_id || !order.routing_id || !order.routing_version || !order.released_at || !order.version_calcul) {
      conflict(`gamme figée absente pour l’OF ${order.id}`)
    }
  }
  const operationRows = await lireOperations(client, construction.sectionId)
  const operationIds = operationRows.map(operation => operation.operation_id)
  const links = await lireOperationLinks(client, operationIds)
  const resources = await lireResources(client, construction.sectionId)
  const externalBounds = await lireExternalBounds(client, operationIds)
  const structureDiagnostics = await diagnosticsOperationsNonEngageables(
    client,
    operationRows.filter(operation => operation.operation_state !== 'COMPLETED').map(operation => operation.operation_id),
    orderIds,
  )
  if (structureDiagnostics.length > 0) {
    conflict(`photographie incomplète : ${[...new Set(structureDiagnostics.map(diagnostic => diagnostic.code))].join(', ')}`)
  }
  const { calendars, windows } = await lireCalendriers(client, section, resources, referenceMs, construction.horizonSeconds)
  const hypotheses = canonicalHypotheses(construction)
  validerHypotheses(construction, hypotheses, orderRows, resources, referenceMs)
  const pools = await lirePools(client, section, calendars, referenceMs, construction.horizonSeconds)
  const plan = await lirePlan(client, construction.sectionId, referenceMs, construction.horizonSeconds)
  const externalCommitmentsInitial = await lireExternalCommitments(client, construction.sectionId, referenceMs, construction.horizonSeconds)
  const refs = await lireExternalRefs(client, orderIds)
  const conversionsResult = await client.query<{ from_unit: string; to_unit: string; factor: string }>(
    'SELECT from_unit, to_unit, factor::text FROM quantity_conversion WHERE site_id = $1 ORDER BY from_unit, to_unit',
    [section.site_id],
  )
  const setupResult = await client.query<{ id: string; from_setup_key: string; to_setup_key: string; setup_seconds: number }>(
    'SELECT id, from_setup_key, to_setup_key, setup_seconds FROM setup_rule WHERE section_id = $1 ORDER BY id',
    [construction.sectionId],
  )
  const externalCommitments = await completerExternalCommitments(
    client,
    construction.acteurId,
    externalCommitmentsInitial,
    referenceMs,
    construction.horizonSeconds,
  )
  const quantityConversions = conversionsResult.rows.map(row => ({
    fromUnit: row.from_unit,
    toUnit: row.to_unit,
    factor: numero(row.factor),
  }))
  const diagnostics: NonNullable<SimulationInput['diagnostics']> = []
  const activeByOperation = new Map<string, { start_at: Date; end_at: Date }[]>()
  for (const segment of plan.activeSegments) {
    const entries = activeByOperation.get(segment.operationId) ?? []
    entries.push({ start_at: new Date(segment.startAt), end_at: new Date(segment.endAt) })
    activeByOperation.set(segment.operationId, entries)
  }

  const preliminary = operationRows.map<OperationCanonical>(row => {
    const order = orderRows.find(candidate => candidate.id === row.work_order_id)!
    const started = row.operation_state !== 'PENDING' || row.started_at !== null
    const completed = row.operation_state === 'COMPLETED'
    const slotIds = links.slots.filter(slot => slot.operation_id === row.operation_id).map(slot => slot.slot_id)
    if (slotIds.length === 0) conflict(`aucun slot éligible figé pour ${row.operation_id}`)
    const predecessors = links.predecessors
      .filter(link => link.operation_id === row.operation_id)
      .map(link => ({
        operationId: link.predecessor_operation_id,
        minDelaySeconds: link.delay_seconds,
        maxDelaySeconds: link.max_delay_seconds ?? undefined,
        completedAt: dateOptional(link.completed_at),
      }))
    for (const bound of externalBounds.filter(candidate => candidate.operationId === row.operation_id && candidate.predecessorOperationId)) {
      predecessors.push({
        operationId: bound.predecessorOperationId!,
        minDelaySeconds: bound.minDelaySeconds,
        maxDelaySeconds: bound.maxDelaySeconds,
        completedAt: bound.completedAt,
      })
      if (!bound.completedAt) {
        diagnostics.push({
          code: 'PREDECESSOR_NOT_SCHEDULABLE',
          orderId: row.work_order_id,
          operationId: row.operation_id,
          detail: `borne externe ${bound.source} sans date de fin connue`,
        })
      }
    }
    const bornes = predecessors
      .filter(predecessor => predecessor.completedAt)
      .map(predecessor => Date.parse(predecessor.completedAt!) + predecessor.minDelaySeconds * 1000)
    const earliestMs = Math.max(referenceMs, order.released_at!.getTime(), ...bornes)
    const remainingValidated = row.progress_remaining_seconds ?? row.state_remaining_seconds ?? undefined
    const remainingValidatedAt = remainingValidated !== undefined
      ? row.progress_remaining_seconds !== null
        ? row.progress_at
        : row.state_updated_at
      : null
    const active = activeByOperation.get(row.operation_id) ?? []
    const occupiedNow = active.some(segment => segment.start_at.getTime() <= referenceMs && segment.end_at.getTime() > referenceMs)
    const progress = started ? {
      conformingQuantity: row.progress_quantity === null ? undefined : numero(row.progress_quantity),
      completedPhases: (row.completed_phases ?? []).filter((phase): phase is 'setup' | 'startup' | 'run' => ['setup', 'startup', 'run'].includes(phase)),
      validatedRemainingSeconds: completed ? 0 : remainingValidated,
      validatedAt: completed ? dateOptional(row.completed_at) : dateOptional(remainingValidatedAt),
      occupied: row.occupied ?? (started ? true : undefined),
      occupancyCertain: row.occupancy_certain ?? occupiedNow,
      workStartedAt: dateOptional(row.progress_work_started_at ?? row.started_at),
      openWindows: windowsProgress(row, windows, links, referenceMs),
    } : undefined
    if (slotIds.every(slotId => (windows.get(slotId) ?? []).length === 0)) {
      diagnostics.push({
        code: 'CALENDAR_CAPACITY',
        orderId: row.work_order_id,
        operationId: row.operation_id,
        detail: 'aucune fenêtre ouverte sur les slots éligibles',
      })
    }
    const workforceNeeds = links.workforce
      .filter(besoin => besoin.operation_id === row.operation_id)
      .map(besoin => ({
        poolId: besoin.pool_id,
        setup: besoin.setup_count,
        startup: besoin.startup_count,
        run: besoin.run_count,
      }))
    for (const besoin of workforceNeeds) {
      if (!pools.some(pool => pool.id === besoin.poolId)) {
        diagnostics.push({
          code: 'WORKFORCE_UNKNOWN',
          orderId: row.work_order_id,
          operationId: row.operation_id,
          detail: `groupe ${besoin.poolId} absent du périmètre`,
        })
      }
    }
    return {
      id: row.operation_id,
      orderId: row.work_order_id,
      label: row.code,
      phaseDurations: {
        setup: numero(row.setup_seconds),
        startup: numero(row.startup_seconds),
        run: 0,
      },
      quantityReference: numero(row.quantity_reference),
      quantityReferenceUnit: row.quantity_unit,
      rawTimeSeconds: numero(row.raw_time_seconds),
      efficiencyRatio: numero(row.efficiency_ratio),
      interruptible: row.interruptible,
      pauseRule: row.pause_rule,
      setupKey: row.setup_key ?? undefined,
      earliestStart: new Date(earliestMs).toISOString(),
      deadline: dateOptional(order.due_at),
      predecessors,
      minDelaySeconds: 0,
      eligibleSlotIds: slotIds,
      workforceNeeds,
      started,
      remainingSeconds: started ? remainingValidated : undefined,
      remainingValidatedAt: started ? dateOptional(remainingValidatedAt) : undefined,
      completedAt: dateOptional(row.completed_at),
      progress,
    }
  })

  const workOrders: WorkOrderCanonical[] = orderRows.map(order => ({
    id: order.id,
    sectionId: order.section_id,
    externalRef: refs.get(order.id),
    state: order.state,
    quantity: order.quantity,
    unit: order.unit,
    dueDate: dateOptional(order.due_at),
    urgency: order.urgency_declared ? {
      declared: true,
      motive: order.urgency_motive ?? undefined,
      authorId: order.urgency_author_id ?? undefined,
      validUntil: dateOptional(order.urgency_valid_until),
      weight: order.urgency_weight === null ? undefined : numero(order.urgency_weight),
    } : { declared: false },
    createdAt: iso(order.created_at),
    selected: !construction.workOrderIds || construction.workOrderIds.includes(order.id),
    snapshotId: order.snapshot_id!,
    routingId: order.routing_id!,
    routingVersion: order.routing_version!,
    releasedAt: iso(order.released_at!),
  }))

  let charges: ReturnType<typeof calculerChargesOperations>
  try {
    charges = calculerChargesOperations({
      workOrders: workOrders.map(order => ({ id: order.id, quantity: order.quantity, unit: order.unit })),
      operations: preliminary.map(operation => ({
        id: operation.id,
        orderId: operation.orderId,
        quantityReference: operation.quantityReference,
        quantityReferenceUnit: operation.quantityReferenceUnit,
        rawTimeSeconds: operation.rawTimeSeconds,
        setupSeconds: operation.phaseDurations.setup,
        startupSeconds: operation.phaseDurations.startup,
        efficiencyRatio: operation.efficiencyRatio,
        started: operation.started,
        remainingSeconds: operation.remainingSeconds,
        remainingValidatedAtUtcMs: operation.remainingValidatedAt ? Date.parse(operation.remainingValidatedAt) : undefined,
        progress: operation.progress ? {
          conformingQuantity: operation.progress.conformingQuantity,
          completedPhases: operation.progress.completedPhases,
          validatedRemainingSeconds: operation.progress.validatedRemainingSeconds,
          validatedAtUtcMs: operation.progress.validatedAt ? Date.parse(operation.progress.validatedAt) : undefined,
          occupied: operation.progress.occupied,
          occupancyCertain: operation.progress.occupancyCertain,
          workStartedAtUtcMs: operation.progress.workStartedAt ? Date.parse(operation.progress.workStartedAt) : undefined,
          openWindows: operation.progress.openWindows?.map(window => ({ startUtcMs: Date.parse(window.from), endUtcMs: Date.parse(window.to) })),
        } : undefined,
      })),
      unitConversions: quantityConversions,
      referenceDateUtcMs: referenceMs,
    })
  } catch (erreur) {
    const message = erreur instanceof Error ? erreur.message : 'charge invalide'
    invalid(`charge de la photographie invalide : ${message}`)
  }
  const chargeMap = new Map(charges.map(charge => [charge.operationId, charge]))
  const operations = preliminary.map(operation => {
    const charge = chargeMap.get(operation.id)!
    return {
      ...operation,
      phaseDurations: {
        setup: charge.setupSeconds,
        startup: charge.startupSeconds,
        run: charge.runSeconds,
      },
      derivedRunSeconds: charge.runSeconds,
      calculatedRemainingSeconds: charge.remainingSeconds,
    }
  })

  const resourcesInput: SimulationInput['resources'] = []
  for (const resource of resources) {
    let target = resourcesInput.find(candidate => candidate.id === resource.id)
    if (!target) {
      target = { id: resource.id, sectionId: resource.section_id, code: resource.code, slots: [] }
      resourcesInput.push(target)
    }
    target.slots.push({
      id: resource.slot_id,
      label: resource.slot_label,
      initialSetupKey: resource.initial_setup_key,
      windows: (windows.get(resource.slot_id) ?? []).map(window => ({
        from: new Date(window.startUtcMs).toISOString(),
        to: new Date(window.endUtcMs).toISOString(),
      })),
    })
  }

  const setupRules = setupResult.rows.map(row => ({
    id: row.id,
    sectionId: construction.sectionId,
    fromSetupKey: row.from_setup_key,
    toSetupKey: row.to_setup_key,
    setupSeconds: row.setup_seconds,
  }))
  const baseInput: SimulationInput = {
    schemaVersion: 1,
    snapshotVersion: SIMULATION_SNAPSHOT_VERSION,
    inputId: construction.inputId ?? crypto.randomUUID(),
    correlationId: construction.correlationId,
    referenceDate: construction.referenceDate.toISOString(),
    timezone: section.timezone,
    horizonSeconds: construction.horizonSeconds,
    sourceRevision: plan.sourceRevision,
    selection: construction.workOrderIds,
    sections: [{
      id: section.id,
      code: section.code,
      profileId: profile.id,
      profileVersion: profile.version,
      priorities: profile.priorities as SimulationInput['sections'][number]['priorities'],
      zones: {
        frozenUntilSeconds: profile.frozen_until_seconds,
        limitedUntilSeconds: profile.limited_until_seconds,
      },
    }],
    workOrders,
    operations,
    quantityConversions,
    resources: resourcesInput,
    calendars,
    workforcePools: pools,
    locks: plan.locks,
    planVersions: plan.planVersions,
    activeSegments: plan.activeSegments,
    externalCommitments,
    externalBounds,
    setupRules,
    diagnostics,
    parameters: {
      seed: construction.parameters.seed,
      threads: construction.parameters.threads,
      timeBudgetSeconds: construction.parameters.timeBudgetSeconds,
      deterministicTimeBudget: construction.parameters.deterministicTimeBudget,
      objective: profile.objective as SimulationInput['parameters']['objective'],
      hypotheses,
      parentSimulationId: construction.parentSimulationId,
    },
    engine: {
      solver: 'ortools-cpsat',
      model: 'photographie-aps-v2',
      profile: `${profile.code}:v${profile.version}`,
      chargeRule: VERSION_REGLE_CHARGE,
    },
  }
  const normalise = normaliserSimulationInput(baseInput)
  const baseBusinessFingerprint = empreinteMetierSimulation(normalise)
  const avecDiff = {
    ...normalise,
    scenarioDiff: construireScenarioDiff(normalise, hypotheses, baseBusinessFingerprint),
  }
  const input = validerSimulationInputCourante(avecDiff)
  return {
    input,
    businessFingerprint: empreinteMetierSimulation(input),
    parametersFingerprint: empreinteParametresSimulation(input),
    storageFingerprint: empreinteStockageSimulation(input),
  }
}

async function verifierParent(client: PoolClient, construction: ConstructionPhotographie): Promise<void> {
  if (!construction.parentSimulationId) return
  const result = await client.query<{ section_id: string }>(
    'SELECT section_id FROM simulation WHERE id = $1',
    [construction.parentSimulationId],
  )
  if (result.rows[0]?.section_id !== construction.sectionId) invalid('simulation parente absente ou hors section')
}

async function executerSoumission(pool: Pool, submission: SoumissionSimulation): Promise<ResultatSoumissionSimulation> {
  return enTransaction(pool, async client => {
    const commande = CreateSimulation.parse(submission.commande)
    await controlerDroit(client, submission.acteurId, 'aps.simulate', commande.sectionId)
    const contenu = { commande }
    const rejeu = await verifierRecu(client, submission.acteurId, submission.cleIdempotence, 'simulation.create', contenu)
    if (rejeu) return { ...(rejeu as Omit<ResultatSoumissionSimulation, 'rejoue' | 'photographie'>), rejoue: true }

    const construction: ConstructionPhotographie = {
      sectionId: commande.sectionId,
      acteurId: submission.acteurId,
      correlationId: submission.correlationId,
      referenceDate: submission.referenceDate ?? new Date(),
      horizonSeconds: commande.horizonSeconds,
      profileId: commande.profileId,
      workOrderIds: commande.workOrderIds,
      parameters: commande.parameters,
      parentSimulationId: commande.parentSimulationId,
      hypotheses: commande.hypotheses,
    }
    await verifierParent(client, construction)
    const photographie = await construirePhotographieDansTransaction(client, construction)
    const entree = await enregistrerEntreeSimulation(client, photographie.storageFingerprint, photographie.input, {
      inputId: photographie.input.inputId,
      snapshotVersion: SIMULATION_SNAPSHOT_VERSION,
      businessFingerprint: photographie.businessFingerprint,
      parametersFingerprint: photographie.parametersFingerprint,
      scenarioDiff: photographie.input.scenarioDiff,
    })
    const simulation = await creerSimulation(client, {
      sectionId: commande.sectionId,
      authorId: submission.acteurId,
      inputId: entree.id,
      label: commande.label,
      parentSimulationId: commande.parentSimulationId,
      correlationId: submission.correlationId,
    })
    const job = await creerJob(client, simulation.id)
    const revision = `SNP-02-v2:${photographie.businessFingerprint}:${photographie.parametersFingerprint}`
    const accepted: SimulationAccepted = {
      schemaVersion: 1,
      simulationId: simulation.id,
      jobId: job.id,
      inputId: entree.id,
      revision,
      correlationId: submission.correlationId,
      statusUrl: `/api/v1/simulations/${simulation.id}`,
    }
    await appendAudit(client, {
      actorId: submission.acteurId,
      action: 'simulation.created',
      entity: 'simulation',
      entityId: simulation.id,
      scope: `section:${commande.sectionId}`,
      correlationId: submission.correlationId,
      result: 'ok',
      motive: commande.label || 'Création d’une photographie APS',
      payload: {
        jobId: job.id,
        inputId: entree.id,
        businessFingerprint: photographie.businessFingerprint,
        parametersFingerprint: photographie.parametersFingerprint,
        scenarioDiff: photographie.input.scenarioDiff,
      },
    })
    await enregistrerRecu(client, submission.acteurId, submission.cleIdempotence, 'simulation.create', contenu, {
      ...accepted,
      businessFingerprint: photographie.businessFingerprint,
      parametersFingerprint: photographie.parametersFingerprint,
    })
    return {
      ...accepted,
      inputId: entree.id,
      revision,
      businessFingerprint: photographie.businessFingerprint,
      parametersFingerprint: photographie.parametersFingerprint,
      rejoue: false,
      photographie: photographie.input,
    }
  }, { isolationLevel: 'REPEATABLE READ' })
}

export async function soumettreSimulationServeur(
  pool: Pool,
  submission: SoumissionSimulation,
): Promise<ResultatSoumissionSimulation> {
  const trace: TraceRefus = {
    acteurId: submission.acteurId,
    action: 'simulation.created',
    entity: 'simulation',
    entityId: null,
    scope: `section:${submission.commande.sectionId}`,
    correlationId: submission.correlationId,
  }
  for (let tentative = 0; tentative < 3; tentative += 1) {
    try {
      return await executerSoumission(pool, submission)
    } catch (erreur) {
      const code = (erreur as { code?: string } | null)?.code
      if ((code === '40001' || code === '40P01') && tentative < 2) continue
      const traduit = traduireErreurPg(erreur)
      await tracerRefus(pool, trace, traduit)
      throw traduit
    }
  }
  throw new ErreurCommandePlanning('CONFLICT', 'soumission impossible après les reprises bornées')
}

export async function relirePhotographieSimulationDansTransaction(
  client: PoolClient,
  simulationId: string,
  acteurId?: string,
): Promise<{ originale: SimulationInput; courante: PhotographieConstruite }> {
  const simulation = await lireSimulation(client, simulationId)
  if (!simulation) throw new ErreurCommandePlanning('NOT_FOUND', `simulation ${simulationId} introuvable`)
  const entree = await lireEntreeSimulation(client, simulation.inputId)
  if (!entree) throw new ErreurCommandePlanning('NOT_FOUND', 'photographie de simulation introuvable')
  const originale = validerPhotographieCommandable(entree.payload)
  const section = originale.sections[0]!
  const construction: ConstructionPhotographie = {
    sectionId: simulation.sectionId,
    acteurId: acteurId ?? simulation.authorId ?? '',
    correlationId: originale.correlationId,
    referenceDate: new Date(originale.referenceDate),
    horizonSeconds: originale.horizonSeconds,
    profileId: section.profileId,
    workOrderIds: originale.selection,
    parameters: {
      seed: originale.parameters.seed,
      threads: originale.parameters.threads,
      timeBudgetSeconds: originale.parameters.timeBudgetSeconds,
      deterministicTimeBudget: originale.parameters.deterministicTimeBudget,
    },
    parentSimulationId: originale.parameters.parentSimulationId,
    hypotheses: originale.parameters.hypotheses.map(hypothesis => ({
      kind: hypothesis.kind,
      label: hypothesis.label,
      detail: hypothesis.detail,
      resourceId: hypothesis.resourceId,
      workOrderId: hypothesis.workOrderId,
      startAt: hypothesis.startAt,
      endAt: hypothesis.endAt,
      weight: hypothesis.weight,
      validUntil: hypothesis.validUntil,
    })) as CommandeCreateSimulation['hypotheses'],
    hypothesesCanonical: originale.parameters.hypotheses,
    inputId: originale.inputId,
  }
  const courante = await construirePhotographieDansTransaction(client, construction)
  if (
    courante.businessFingerprint !== entree.businessFingerprint ||
    courante.parametersFingerprint !== entree.parametersFingerprint
  ) {
    throw new ErreurCommandePlanning('VERSION_STALE', 'les données sources ont changé : un recalcul explicite est requis')
  }
  await verifierHypothesesEffectives(client, originale)
  return { originale, courante }
}

export interface ContextePhotographie {
  contexte: ContextePlanification
  segmentsActifs: PlanSegment[]
  externalOperationIds: Set<string>
}

export function contexteDomainDepuisPhotographie(
  input: SimulationInput,
  checkedAt = new Date(input.referenceDate),
): ContextePhotographie {
  const referenceMs = Date.parse(input.referenceDate)
  const checkedMs = checkedAt.getTime()
  const relatifPhoto = (valeur: string) => (Date.parse(valeur) - referenceMs) / 1000
  const orders = new Map(input.workOrders.map(order => [order.id, order]))
  const operations = new Map<string, PlanOperation>()
  for (const operation of input.operations) {
    if (operation.completedAt) continue
    const order = orders.get(operation.orderId)!
    const durationSeconds = operation.calculatedRemainingSeconds ?? operation.remainingSeconds ??
      operation.phaseDurations.setup + operation.phaseDurations.startup + operation.phaseDurations.run
    if (durationSeconds <= 0) continue
    const lock = input.locks.find(candidate => candidate.operationId === operation.id)
    const startedSegment = input.activeSegments?.find(segment => segment.operationId === operation.id)
    operations.set(operation.id, {
      id: operation.id,
      orderId: operation.orderId,
      durationSeconds,
      interruptible: operation.interruptible,
      predecessors: operation.predecessors.map(predecessor => ({
        id: predecessor.operationId,
        minDelaySeconds: predecessor.minDelaySeconds,
        maxDelaySeconds: predecessor.maxDelaySeconds,
        completedEndSeconds: predecessor.completedAt ? relatifPhoto(predecessor.completedAt) : undefined,
      })),
      earliestStartSeconds: relatifPhoto(operation.earliestStart),
      minDelaySeconds: 0,
      slotIds: operation.eligibleSlotIds,
      setupKey: operation.setupKey,
      setupSeconds: operation.phaseDurations.setup,
      phaseDurations: { ...operation.phaseDurations, unallocated: 0 },
      workforce: operation.workforceNeeds.map(besoin => ({ poolId: besoin.poolId, count: besoin.run })),
      workforcePhases: operation.workforceNeeds,
      pauseRule: operation.pauseRule,
      started: operation.started,
      startedSegment: startedSegment ? {
        slotId: startedSegment.slotId,
        start: relatifPhoto(startedSegment.startAt),
        end: relatifPhoto(startedSegment.endAt),
        phases: startedSegment.phases,
      } : undefined,
      referenceSegments: (input.activeSegments ?? []).filter(segment => segment.operationId === operation.id).map(segment => ({
        operationId: operation.id,
        slotId: segment.slotId,
        start: relatifPhoto(segment.startAt),
        end: relatifPhoto(segment.endAt),
        phases: segment.phases,
      })),
      locked: lock ? {
        slotId: lock.slotId,
        start: relatifPhoto(lock.startAt),
        end: relatifPhoto(lock.endAt),
      } : undefined,
      dueSeconds: operation.deadline ? relatifPhoto(operation.deadline) : undefined,
      urgent: order.urgency?.declared === true && (!order.urgency.validUntil || Date.parse(order.urgency.validUntil) > checkedMs),
      createdSeconds: relatifPhoto(order.createdAt),
    })
  }

  const slots = new Map<string, { id: string; windows: { start: number; end: number }[]; initialSetupKey?: string | null }>()
  for (const resource of input.resources) {
    for (const slot of resource.slots) {
      let windows = normalizeWindows((slot.windows ?? []).map(window => ({
        start: relatifPhoto(window.from),
        end: relatifPhoto(window.to),
      })), input.horizonSeconds)
      for (const hypothesis of input.parameters.hypotheses) {
        if (hypothesis.resourceId !== resource.id || !hypothesis.startAt || !hypothesis.endAt) continue
        const start = relatifPhoto(hypothesis.startAt)
        const end = relatifPhoto(hypothesis.endAt)
        if (hypothesis.kind === 'breakdown') windows = subtractWindow(windows, start, end, input.horizonSeconds)
        if (hypothesis.kind === 'overtime') windows = normalizeWindows([...windows, { start, end }], input.horizonSeconds)
      }
      slots.set(slot.id, { id: slot.id, windows, initialSetupKey: slot.initialSetupKey ?? null })
    }
  }
  const segmentsActifs: PlanSegment[] = (input.activeSegments ?? []).map(segment => ({
    operationId: segment.operationId,
    slotId: segment.slotId,
    start: relatifPhoto(segment.startAt),
    end: relatifPhoto(segment.endAt),
    phases: segment.phases,
  }))
  const externalOperationIds = new Set<string>()
  for (const commitment of input.externalCommitments ?? []) {
    externalOperationIds.add(commitment.operationId)
    let operation = operations.get(commitment.operationId)
    if (!operation) {
      operation = {
        id: commitment.operationId,
        orderId: commitment.orderId,
        durationSeconds: 0,
        interruptible: commitment.interruptible!,
        predecessors: [],
        minDelaySeconds: 0,
        slotIds: commitment.eligibleSlotIds!,
        setupKey: commitment.setupKey,
        setupSeconds: commitment.setupSeconds!,
        workforce: commitment.workforceNeeds!.map(besoin => ({ poolId: besoin.poolId, count: besoin.run })),
        workforcePhases: commitment.workforceNeeds,
        pauseRule: commitment.pauseRule,
        started: commitment.started!,
        createdSeconds: relatifPhoto(commitment.createdAt!),
      }
      operations.set(commitment.operationId, operation)
    }
    operation.durationSeconds += commitment.durationSeconds!
    if (commitment.phases) {
      const totals = operation.phaseDurations ?? { setup: 0, startup: 0, run: 0, unallocated: 0 }
      operation.phaseDurations = {
        setup: totals.setup + commitment.phases.setup,
        startup: totals.startup + commitment.phases.startup,
        run: totals.run + commitment.phases.run,
        unallocated: totals.unallocated + commitment.phases.unallocated,
      }
    }
    if (commitment.slotId && !slots.has(commitment.slotId)) {
      slots.set(commitment.slotId, {
        id: commitment.slotId,
        windows: commitment.windows!.map(window => ({ start: relatifPhoto(window.from), end: relatifPhoto(window.to) })),
      })
    }
    segmentsActifs.push({
      operationId: commitment.operationId,
      slotId: commitment.slotId!,
      start: relatifPhoto(commitment.startAt),
      end: relatifPhoto(commitment.endAt),
      phases: commitment.phases,
    })
  }

  const section = input.sections[0]!
  return {
    contexte: {
      origineUtcMs: referenceMs,
      horizonSeconds: input.horizonSeconds,
      operations: [...operations.values()],
      slots: [...slots.values()],
      setupRules: (input.setupRules ?? []).map(rule => ({
        fromSetupKey: rule.fromSetupKey,
        toSetupKey: rule.toSetupKey,
        setupSeconds: rule.setupSeconds,
      })),
      workforcePools: input.workforcePools.flatMap(pool => pool.windows.map(window => ({
        poolId: pool.id,
        start: relatifPhoto(window.from),
        end: relatifPhoto(window.to),
        headcount: window.headcount,
      }))),
      zones: section.zones!,
      nowSeconds: (checkedMs - referenceMs) / 1000,
    },
    segmentsActifs,
    externalOperationIds,
  }
}

export function assurerResultatSimulationEngageable(payload: unknown, input?: SimulationInput, checkedAt = new Date()): void {
  if (!input) {
    throw new ErreurCommandePlanning('CONFLICT', 'la photographie originale est requise pour vérifier le résultat industriel')
  }
  const verification = verifyPersistedSolution({ input, result: payload, checkedAt })
  if (
    verification.decision !== 'ACCEPTED' ||
    !verification.physicalValid ||
    !verification.complete ||
    !verification.engagementCandidate ||
    !['OPTIMAL', 'FEASIBLE'].includes(verification.solverStatus)
  ) {
    const codes = verification.violations.map(violation => violation.code)
    const stale = codes.some(code => ['CONTROLLER_VERSION_STALE', 'FINGERPRINT_MISMATCH'].includes(code))
    throw new ErreurCommandePlanning(
      stale ? 'VERSION_STALE' : 'CONFLICT',
      `résultat industriel refusé par ${verification.controllerVersion} : ${codes.join(', ') || 'preuve absente ou candidat incomplet'}`,
    )
  }
}

function phasesDeResultat(value: unknown, duration: number, index: number): PhaseSeconds {
  if (!value || typeof value !== 'object') {
    throw new ErreurCommandePlanning('CONFLICT', `phases absentes pour le segment industriel ${index}`)
  }
  const candidate = value as Record<string, unknown>
  const phases = {
    setup: candidate.setup,
    startup: candidate.startup,
    run: candidate.run,
    unallocated: candidate.unallocated,
  }
  if (Object.values(phases).some(duration => typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration < 0)) {
    throw new ErreurCommandePlanning('CONFLICT', `phases invalides pour le segment industriel ${index}`)
  }
  const total = (phases.setup as number) + (phases.startup as number) + (phases.run as number) + (phases.unallocated as number)
  if (total !== duration) {
    throw new ErreurCommandePlanning('CONFLICT', `somme des phases incohérente pour le segment industriel ${index}`)
  }
  return phases as PhaseSeconds
}

export function segmentsDeResultatIndustriel(input: SimulationInput, payload: unknown, checkedAt = new Date()): SegmentEntree[] {
  assurerResultatSimulationEngageable(payload, input, checkedAt)
  const resultat = payload as {
    segments?: unknown
    operationStates?: unknown
    unplaced?: unknown
  }
  if (!Array.isArray(resultat.segments) || !Array.isArray(resultat.operationStates) || !Array.isArray(resultat.unplaced)) {
    throw new ErreurCommandePlanning('CONFLICT', 'résultat industriel incomplet')
  }
  if (resultat.unplaced.length > 0) throw new ErreurCommandePlanning('CONFLICT', 'un résultat avec des opérations non placées ne peut pas être engagé')
  const states = new Map<string, { placed?: unknown; slotId?: unknown; firstStart?: unknown; realEnd?: unknown; durationSeconds?: unknown }>()
  for (const value of resultat.operationStates) {
    if (!value || typeof value !== 'object') throw new ErreurCommandePlanning('CONFLICT', 'état d’opération invalide')
    const state = value as { operationId?: unknown; placed?: unknown; slotId?: unknown; firstStart?: unknown; realEnd?: unknown; durationSeconds?: unknown }
    if (typeof state.operationId !== 'string' || states.has(state.operationId)) throw new ErreurCommandePlanning('CONFLICT', 'état d’opération absent ou dupliqué')
    states.set(state.operationId, state)
  }
  const slots = new Map(input.resources.flatMap(resource => resource.slots.map(slot => [slot.id, { slot, resource }] as const)))
  const referenceMs = Date.parse(input.referenceDate)
  const segments: (SegmentEntree & { index: number; fixed: boolean; duration: number })[] = []
  for (const [index, value] of resultat.segments.entries()) {
    if (!value || typeof value !== 'object') throw new ErreurCommandePlanning('CONFLICT', 'segment industriel invalide')
    const segment = value as Record<string, unknown>
    if (segment.index !== index || typeof segment.operationId !== 'string' || typeof segment.slotId !== 'string' ||
      typeof segment.resourceId !== 'string' || typeof segment.start !== 'number' || typeof segment.end !== 'number' ||
      !Number.isSafeInteger(segment.start) || !Number.isSafeInteger(segment.end) || segment.end <= segment.start || typeof segment.fixed !== 'boolean') {
      throw new ErreurCommandePlanning('CONFLICT', `segment industriel invalide à l’index ${index}`)
    }
    const operation = input.operations.find(candidate => candidate.id === segment.operationId)
    const state = states.get(segment.operationId)
    const cible = slots.get(segment.slotId)
    if (!operation || operation.completedAt || input.workOrders.find(order => order.id === operation.orderId)?.selected === false || !state || state.placed !== true) {
      throw new ErreurCommandePlanning('CONFLICT', `affectation ${String(segment.operationId)} hors sélection, terminée ou non placée`)
    }
    if (!operation.eligibleSlotIds.includes(segment.slotId) || cible?.resource.id !== segment.resourceId || state.slotId !== segment.slotId) {
      throw new ErreurCommandePlanning('CONFLICT', `slot ${segment.slotId} inéligible pour ${operation.id}`)
    }
    if (typeof state.durationSeconds !== 'number' || !Number.isSafeInteger(state.durationSeconds) || state.durationSeconds <= 0) {
      throw new ErreurCommandePlanning('CONFLICT', `durée d’état invalide pour ${operation.id}`)
    }
    const phases = phasesDeResultat(segment.phases, segment.end - segment.start, index)
    segments.push({
      index,
      fixed: segment.fixed,
      duration: segment.end - segment.start,
      operationId: operation.id,
      slotId: segment.slotId,
      startAt: new Date(referenceMs + segment.start * 1000),
      endAt: new Date(referenceMs + segment.end * 1000),
      phases,
    })
  }
  for (const [operationId, state] of states) {
    const operationSegments = segments.filter(segment => segment.operationId === operationId)
    if (state.placed === true && operationSegments.length === 0) throw new ErreurCommandePlanning('CONFLICT', `segments absents pour ${operationId}`)
    if (state.placed !== true) {
      if (operationSegments.length > 0) throw new ErreurCommandePlanning('CONFLICT', `segments pour une opération non placée ${operationId}`)
      continue
    }
    const first = Math.min(...operationSegments.map(segment => (segment.startAt.getTime() - referenceMs) / 1000))
    const last = Math.max(...operationSegments.map(segment => (segment.endAt.getTime() - referenceMs) / 1000))
    if (state.firstStart !== first || state.realEnd !== last) throw new ErreurCommandePlanning('CONFLICT', `bornes d’état incohérentes pour ${operationId}`)
    const duration = operationSegments.reduce((sum, segment) => sum + segment.duration, 0)
    const fixed = operationSegments.every(segment => segment.fixed)
    const expectedDuration = state.durationSeconds
    if (typeof expectedDuration !== 'number' || !Number.isSafeInteger(expectedDuration) || expectedDuration <= 0) {
      throw new ErreurCommandePlanning('CONFLICT', `durée d’état invalide pour ${operationId}`)
    }
    if ((!fixed && duration !== expectedDuration) || (fixed && duration < expectedDuration)) {
      throw new ErreurCommandePlanning('CONFLICT', `durée des segments incohérente pour ${operationId}`)
    }
  }
  return segments.map(({ operationId, slotId, startAt, endAt, phases }) => ({ operationId, slotId, startAt, endAt, phases }))
}

export async function lireSegmentsResultatSimulationDansTransaction(
  client: PoolClient,
  simulationId: string,
  checkedAt = new Date(),
): Promise<SegmentEntree[]> {
  const result = await client.query<{
    payload: unknown
    input_payload: unknown
    solver_status: string
    job_state: string
  }>(
    `SELECT sr.payload, si.payload AS input_payload, sr.solver_status, j.state AS job_state
     FROM simulation s
     JOIN simulation_input si ON si.id = s.input_id
     JOIN job j ON j.simulation_id = s.id
     JOIN simulation_result sr ON sr.job_id = j.id
     WHERE s.id = $1
     ORDER BY sr.created_at DESC LIMIT 1`,
    [simulationId],
  )
  const row = result.rows[0]
  if (!row) throw new ErreurCommandePlanning('NOT_FOUND', 'résultat de simulation introuvable')
  if (row.job_state !== 'SUCCEEDED' || !['OPTIMAL', 'FEASIBLE'].includes(row.solver_status)) {
    throw new ErreurCommandePlanning('CONFLICT', 'aucun résultat vérifié ne peut être prévisualisé')
  }
  const input = validerPhotographieCommandable(row.input_payload)
  return segmentsDeResultatIndustriel(input, row.payload, checkedAt)
}

export async function verifierHypothesesEffectives(client: PoolClient, input: SimulationInput): Promise<void> {
  for (const hypothesis of input.parameters.hypotheses) {
    let effective = false
    if (hypothesis.kind === 'breakdown') {
      const result = await client.query(
        `SELECT 1 FROM calendar_exception e
         JOIN calendar_assignment a ON a.calendar_id = e.calendar_id
         WHERE a.resource_id = $1 AND e.start_at = $2 AND e.end_at = $3
         LIMIT 1`,
        [hypothesis.resourceId, hypothesis.startAt, hypothesis.endAt],
      )
      effective = result.rowCount === 1
    } else if (hypothesis.kind === 'overtime') {
      const result = await client.query(
        `SELECT 1 FROM calendar_assignment
         WHERE resource_id = $1 AND from_at <= $2 AND to_at >= $3
         LIMIT 1`,
        [hypothesis.resourceId, hypothesis.startAt, hypothesis.endAt],
      )
      effective = result.rowCount === 1
    } else if (hypothesis.kind === 'urgency') {
      const result = await client.query<{
        motive: string | null
        valid_until: Date | null
        weight: string | null
      }>(
        `SELECT urgency_motive AS motive, urgency_valid_until AS valid_until, urgency_weight::text AS weight
         FROM work_order WHERE id = $1 AND urgency_declared`,
        [hypothesis.workOrderId],
      )
      const order = result.rows[0]
      effective = order !== undefined && order.weight !== null && order.motive === hypothesis.label &&
        numero(order.weight) === hypothesis.weight &&
        (hypothesis.validUntil
          ? order.valid_until?.getTime() === Date.parse(hypothesis.validUntil)
          : !order.valid_until || order.valid_until.getTime() > Date.parse(input.referenceDate))
    }
    if (!effective) {
      throw new ErreurCommandePlanning('VERSION_STALE', `hypothèse ${hypothesis.id} absente ou incompatible : recalcul requis`)
    }
  }
}
