import { initialSchedulingProfile, type AdminCommand } from '@mespa/contracts'
import {
  fusionner,
  fenetresOuvertes,
  localVersUtc,
  type CalendarException,
  type Cycle,
  type Window,
} from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { controlerDroitScope } from './autorisations.js'
import {
  executerCommandeAdmin,
  scopeCalendar,
  scopeResource,
  scopeSection,
  scopeSite,
  type CommandeAdminBase,
} from './commande-admin.js'
import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'
import {
  ajouterExceptionCalendrier,
  declarerEffectif,
} from './referentiels.js'
import { verrouillerPerimetreSections } from './verrous.js'

type Command = AdminCommand
export type SiteCreate = Extract<Command, { kind: 'site.create' }>
export type SectionCreate = Extract<Command, { kind: 'section.create' }>
export type ResourceCreate = Extract<Command, { kind: 'resource.create' }>
export type ResourceUpdate = Extract<Command, { kind: 'resource.update' }>
export type ResourceGroupCreate = Extract<Command, { kind: 'resource-group.create' }>
export type CalendarCreate = Extract<Command, { kind: 'calendar.create' }>
export type CalendarAssign = Extract<Command, { kind: 'calendar.assign' }>
export type CalendarExceptionCommand = Extract<Command, { kind: 'calendar.exception' }>
export type WorkforceCreate = Extract<Command, { kind: 'workforce.create' }>
export type WorkforceShare = Extract<Command, { kind: 'workforce.share' }>

const GLOBAL_SCOPE = { kind: 'global', refId: '00000000-0000-0000-0000-000000000000' } as const

export async function creerSiteAdmin(pool: Pool, base: CommandeAdminBase, command: SiteCreate) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.organization.write', GLOBAL_SCOPE, async client => {
    const result = await client.query<{ id: string; lock_version: number }>(
      'INSERT INTO site (code, timezone) VALUES ($1, $2) RETURNING id, lock_version',
      [command.code, command.timezone],
    )
    return {
      result: { siteId: result.rows[0]!.id, version: result.rows[0]!.lock_version },
      entity: 'site',
      entityId: result.rows[0]!.id,
      auditPayload: { code: command.code, timezone: command.timezone },
      invalidateSimulations: false,
    }
  })
}

export async function creerSectionAdmin(pool: Pool, base: CommandeAdminBase, command: SectionCreate) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.organization.write', client => scopeSite(client, command.siteId), async client => {
    await client.query('SELECT id FROM site WHERE id = $1 FOR UPDATE', [command.siteId])
    const result = await client.query<{ id: string; lock_version: number }>(
      'INSERT INTO section (site_id, code, name) VALUES ($1, $2, $3) RETURNING id, lock_version',
      [command.siteId, command.code, command.name],
    )
    const sectionId = result.rows[0]!.id
    const profile = initialSchedulingProfile(`PROFIL-${command.code}`.slice(0, 80))
    const publishedAt = base.at ?? new Date()
    const insertedProfile = await client.query<{ id: string }>(
      `INSERT INTO scheduling_profile (
         section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds,
         published_by, published_at, publication_reason, created_at
       ) VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $8) RETURNING id`,
      [
        sectionId,
        profile.code,
        JSON.stringify(profile.priorities),
        JSON.stringify(profile.objective),
        profile.zones.frozenUntilSeconds,
        profile.zones.limitedUntilSeconds,
        base.acteurId,
        publishedAt,
        base.reason,
      ],
    )
    const profileId = insertedProfile.rows[0]!.id
    return {
      result: { sectionId, version: result.rows[0]!.lock_version, profileId },
      entity: 'section',
      entityId: sectionId,
      sectionIds: [sectionId],
      auditPayload: { siteId: command.siteId, code: command.code, profileId },
      invalidateSimulations: false,
    }
  })
}

export async function creerRessourceAdmin(pool: Pool, base: CommandeAdminBase, command: ResourceCreate) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.organization.write', client => scopeSection(client, command.sectionId), async client => {
    await verrouillerPerimetreSections(client, [command.sectionId])
    const resource = await client.query<{ id: string; lock_version: number }>(
      'INSERT INTO resource (section_id, code, kind) VALUES ($1, $2, $3) RETURNING id, lock_version',
      [command.sectionId, command.code, command.resourceKind],
    )
    const resourceId = resource.rows[0]!.id
    const slotIds: string[] = []
    for (const slot of command.slots) {
      const inserted = await client.query<{ id: string }>(
        'INSERT INTO resource_slot (resource_id, label, initial_setup_key) VALUES ($1, $2, $3) RETURNING id',
        [resourceId, slot.label, slot.initialSetupKey ?? null],
      )
      slotIds.push(inserted.rows[0]!.id)
    }
    return {
      result: { resourceId, slotIds, version: resource.rows[0]!.lock_version },
      entity: 'resource',
      entityId: resourceId,
      sectionIds: [command.sectionId],
      auditPayload: { code: command.code, slotCount: slotIds.length },
    }
  })
}

export async function modifierRessourceAdmin(pool: Pool, base: CommandeAdminBase, command: ResourceUpdate) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.organization.write', client => scopeResource(client, command.resourceId), async client => {
    const found = await client.query<{ section_id: string }>(
      'SELECT section_id FROM resource WHERE id = $1',
      [command.resourceId],
    )
    const sectionId = found.rows[0]!.section_id
    await verrouillerPerimetreSections(client, [sectionId])
    const current = await client.query<{ lock_version: number }>(
      'SELECT lock_version FROM resource WHERE id = $1 FOR UPDATE',
      [command.resourceId],
    )
    if (current.rows[0]!.lock_version !== command.expectedVersion) {
      throw new ErreurCommandePlanning('VERSION_STALE', `version attendue ${command.expectedVersion}, version courante ${current.rows[0]!.lock_version}`)
    }
    const updated = await client.query<{ lock_version: number }>(
      `UPDATE resource SET code = $2,
         disabled_at = CASE WHEN $3 THEN $4 ELSE disabled_at END,
         valid_from = CASE WHEN $5 THEN $6 ELSE valid_from END,
         valid_to = CASE WHEN $7 THEN $8 ELSE valid_to END,
         lock_version = lock_version + 1, updated_at = $9
       WHERE id = $1 RETURNING lock_version`,
      [
        command.resourceId,
        command.code,
        command.disabledAt !== undefined,
        command.disabledAt ? new Date(command.disabledAt) : null,
        command.validFrom !== undefined,
        command.validFrom ? new Date(command.validFrom) : null,
        command.validTo !== undefined,
        command.validTo ? new Date(command.validTo) : null,
        base.at ?? new Date(),
      ],
    )
    return {
      result: { resourceId: command.resourceId, version: updated.rows[0]!.lock_version },
      entity: 'resource',
      entityId: command.resourceId,
      sectionIds: [sectionId],
      auditPayload: { code: command.code, expectedVersion: command.expectedVersion },
    }
  })
}

export async function creerGroupeAlternativesAdmin(pool: Pool, base: CommandeAdminBase, command: ResourceGroupCreate) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.organization.write', client => scopeSection(client, command.sectionId), async client => {
    await verrouillerPerimetreSections(client, [command.sectionId])
    const slots = await client.query<{ id: string }>(
      `SELECT sl.id FROM resource_slot sl JOIN resource r ON r.id = sl.resource_id
       WHERE sl.id = ANY($1::uuid[]) AND r.section_id = $2
         AND sl.disabled_at IS NULL AND r.disabled_at IS NULL`,
      [command.slotIds, command.sectionId],
    )
    if (slots.rowCount !== command.slotIds.length) {
      throw new ErreurCommandePlanning('INVALID_CONTENT', 'chaque slot du groupe doit être actif et appartenir à la section')
    }
    const group = await client.query<{ id: string; lock_version: number }>(
      'INSERT INTO resource_group (section_id, code) VALUES ($1, $2) RETURNING id, lock_version',
      [command.sectionId, command.code],
    )
    const groupId = group.rows[0]!.id
    for (const slotId of command.slotIds) {
      await client.query('INSERT INTO resource_group_slot (group_id, slot_id) VALUES ($1, $2)', [groupId, slotId])
    }
    return {
      result: { groupId, version: group.rows[0]!.lock_version },
      entity: 'resource_group',
      entityId: groupId,
      sectionIds: [command.sectionId],
      auditPayload: { code: command.code, slotCount: command.slotIds.length },
    }
  })
}

async function sectionsCalendrier(client: PoolClient, calendarId: string): Promise<string[]> {
  const result = await client.query<{ section_id: string }>(
    `SELECT r.section_id FROM calendar_assignment a JOIN resource r ON r.id = a.resource_id
     WHERE a.calendar_id = $1
     UNION
     SELECT wp.section_id FROM calendar_assignment a JOIN workforce_pool wp ON wp.id = a.pool_id
     WHERE a.calendar_id = $1
     UNION
     SELECT wps.section_id FROM calendar_assignment a JOIN workforce_pool_section wps ON wps.pool_id = a.pool_id
     WHERE a.calendar_id = $1`,
    [calendarId],
  )
  return result.rows.map(row => row.section_id)
}

export async function creerCalendrierAdmin(pool: Pool, base: CommandeAdminBase, command: CalendarCreate) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.calendar.write', client => scopeSite(client, command.siteId), async client => {
    const sections = await client.query<{ id: string }>('SELECT id FROM section WHERE site_id = $1 ORDER BY id', [command.siteId])
    const sectionIds = sections.rows.map(row => row.id)
    await verrouillerPerimetreSections(client, sectionIds)
    const calendar = await client.query<{ id: string; lock_version: number }>(
      'INSERT INTO calendar (site_id, label) VALUES ($1, $2) RETURNING id, lock_version',
      [command.siteId, command.label],
    )
    const calendarId = calendar.rows[0]!.id
    const cycleIds: string[] = []
    for (const cycle of command.cycles) {
      const inserted = await client.query<{ id: string }>(
        'INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, $2) RETURNING id',
        [calendarId, cycle.label],
      )
      const cycleId = inserted.rows[0]!.id
      cycleIds.push(cycleId)
      for (const shift of cycle.shifts) {
        await client.query(
          'INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local) VALUES ($1, $2, $3, $4)',
          [cycleId, shift.daysOfWeek, shift.startLocal, shift.endLocal],
        )
      }
    }
    for (const exception of command.exceptions) {
      await client.query(
        `INSERT INTO calendar_exception (calendar_id, kind, start_at, end_at, label)
         VALUES ($1, $2, $3, $4, $5)`,
        [calendarId, exception.kind, new Date(exception.startAt), new Date(exception.endAt), exception.label],
      )
    }
    return {
      result: { calendarId, cycleIds, version: calendar.rows[0]!.lock_version },
      entity: 'calendar',
      entityId: calendarId,
      sectionIds,
      auditPayload: { label: command.label, cycleCount: cycleIds.length },
    }
  })
}

export async function affecterCalendrierAdmin(pool: Pool, base: CommandeAdminBase, command: CalendarAssign) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.calendar.write', client => scopeCalendar(client, command.calendarId), async client => {
    const calendar = await client.query<{ site_id: string }>(
      'SELECT site_id FROM calendar WHERE id = $1',
      [command.calendarId],
    )
    const siteId = calendar.rows[0]!.site_id
    const cycle = await client.query(
      'SELECT 1 FROM calendar_cycle WHERE id = $1 AND calendar_id = $2',
      [command.cycleId, command.calendarId],
    )
    if (!cycle.rows[0]) throw new ErreurCommandePlanning('INVALID_CONTENT', 'cycle étranger au calendrier')
    let sectionIds: string[] = []
    if (command.resourceId) {
      const resource = await client.query<{ section_id: string; site_id: string }>(
        `SELECT r.section_id, s.site_id FROM resource r JOIN section s ON s.id = r.section_id WHERE r.id = $1`,
        [command.resourceId],
      )
      if (!resource.rows[0] || resource.rows[0].site_id !== siteId) {
        throw new ErreurCommandePlanning('INVALID_CONTENT', 'ressource étrangère au site du calendrier')
      }
      sectionIds = [resource.rows[0].section_id]
    } else {
      const pool = await client.query<{ section_id: string; site_id: string }>(
        `SELECT wp.section_id, s.site_id FROM workforce_pool wp JOIN section s ON s.id = wp.section_id WHERE wp.id = $1`,
        [command.poolId],
      )
      if (!pool.rows[0] || pool.rows[0].site_id !== siteId) {
        throw new ErreurCommandePlanning('INVALID_CONTENT', 'groupe étranger au site du calendrier')
      }
      const shared = await client.query<{ section_id: string }>(
        'SELECT section_id FROM workforce_pool_section WHERE pool_id = $1',
        [command.poolId],
      )
      sectionIds = [pool.rows[0].section_id, ...shared.rows.map(row => row.section_id)]
    }
    await verrouillerPerimetreSections(client, sectionIds)
    const assigned = await client.query<{ id: string; lock_version: number }>(
      `INSERT INTO calendar_assignment (calendar_id, resource_id, pool_id, cycle_id, from_at, to_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, lock_version`,
      [
        command.calendarId,
        command.resourceId ?? null,
        command.poolId ?? null,
        command.cycleId,
        new Date(command.fromAt),
        new Date(command.toAt),
      ],
    )
    return {
      result: { assignmentId: assigned.rows[0]!.id, version: assigned.rows[0]!.lock_version },
      entity: 'calendar_assignment',
      entityId: assigned.rows[0]!.id,
      sectionIds,
      auditPayload: { calendarId: command.calendarId, cycleId: command.cycleId },
    }
  })
}

export async function ajouterExceptionCalendrierAdmin(pool: Pool, base: CommandeAdminBase, command: CalendarExceptionCommand) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.calendar.write', client => scopeCalendar(client, command.calendarId), async client => {
    const sectionIds = await sectionsCalendrier(client, command.calendarId)
    const exceptionId = await ajouterExceptionCalendrier(client, command.calendarId, {
      kind: command.exception.kind,
      startAt: new Date(command.exception.startAt),
      endAt: new Date(command.exception.endAt),
      label: command.exception.label,
    })
    return {
      result: { exceptionId },
      entity: 'calendar_exception',
      entityId: exceptionId,
      sectionIds,
      auditPayload: { calendarId: command.calendarId, kind: command.exception.kind },
    }
  })
}

export async function creerEffectifAdmin(pool: Pool, base: CommandeAdminBase, command: WorkforceCreate) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.workforce.write', client => scopeSection(client, command.sectionId), async client => {
    await verrouillerPerimetreSections(client, [command.sectionId])
    const inserted = await client.query<{ id: string; lock_version: number }>(
      'INSERT INTO workforce_pool (section_id, code) VALUES ($1, $2) RETURNING id, lock_version',
      [command.sectionId, command.code],
    )
    const poolId = inserted.rows[0]!.id
    await declarerEffectif(client, poolId, command.windows.map(window => ({
      startAt: new Date(window.startAt),
      endAt: new Date(window.endAt),
      headcount: window.headcount,
    })))
    return {
      result: { poolId, version: inserted.rows[0]!.lock_version },
      entity: 'workforce_pool',
      entityId: poolId,
      sectionIds: [command.sectionId],
      auditPayload: { code: command.code, windowCount: command.windows.length },
    }
  })
}

export async function partagerEffectifAdmin(pool: Pool, base: CommandeAdminBase, command: WorkforceShare) {
  return executerCommandeAdmin(pool, base, command.kind, command, 'admin.workforce.write', client => scopeSection(client, command.sectionId), async client => {
    const owner = await client.query<{ section_id: string; site_id: string }>(
      `SELECT wp.section_id, s.site_id FROM workforce_pool wp
       JOIN section s ON s.id = wp.section_id WHERE wp.id = $1`,
      [command.poolId],
    )
    const ownerRow = owner.rows[0]
    if (!ownerRow) throw new ErreurCommandePlanning('NOT_FOUND', 'groupe d’effectif introuvable')
    const target = await client.query<{ site_id: string }>(
      'SELECT site_id FROM section WHERE id = $1 FOR UPDATE',
      [command.sectionId],
    )
    const targetRow = target.rows[0]
    if (!targetRow) throw new ErreurCommandePlanning('NOT_FOUND', 'section invitée introuvable')
    if (ownerRow.section_id === command.sectionId) {
      throw new ErreurCommandePlanning('INVALID_CONTENT', 'le groupe appartient déjà à cette section')
    }
    if (ownerRow.site_id !== targetRow.site_id) {
      throw new ErreurCommandePlanning('INVALID_CONTENT', 'le partage est limité aux sections du même site')
    }
    await verrouillerPerimetreSections(client, [ownerRow.section_id, command.sectionId])
    await client.query(
      'INSERT INTO workforce_pool_section (pool_id, section_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [command.poolId, command.sectionId],
    )
    return {
      result: { poolId: command.poolId, sectionId: command.sectionId },
      entity: 'workforce_pool_section',
      entityId: command.poolId,
      sectionIds: [ownerRow.section_id, command.sectionId],
      auditPayload: { ownerSectionId: ownerRow.section_id, sectionId: command.sectionId },
    }
  })
}

interface AssignmentRow {
  calendar_id: string
  cycle_id: string
  from_at: Date
  to_at: Date
}

async function lireCycle(client: PoolClient, cycleId: string): Promise<Cycle> {
  const shifts = await client.query<{ days_of_week: number[]; start_local: string; end_local: string }>(
    'SELECT days_of_week, start_local, end_local FROM calendar_shift WHERE cycle_id = $1 ORDER BY id',
    [cycleId],
  )
  return {
    id: cycleId,
    shifts: shifts.rows.map(row => ({
      daysOfWeek: row.days_of_week,
      startLocal: row.start_local,
      endLocal: row.end_local,
    })),
  }
}

async function ouverturesAffectation(
  client: PoolClient,
  timezone: string,
  assignment: AssignmentRow,
  fromMs: number,
  toMs: number,
): Promise<Window[]> {
  const from = Math.max(fromMs, assignment.from_at.getTime())
  const to = Math.min(toMs, assignment.to_at.getTime())
  if (to <= from) return []
  const cycle = await lireCycle(client, assignment.cycle_id)
  const exceptions = await client.query<{ id: string; kind: 'closure' | 'maintenance'; start_at: Date; end_at: Date }>(
    `SELECT id, kind, start_at, end_at FROM calendar_exception
     WHERE calendar_id = $1 AND start_at < $3 AND end_at > $2`,
    [assignment.calendar_id, new Date(from), new Date(to)],
  )
  const calendarExceptions: CalendarException[] = exceptions.rows.map(row => ({
    id: row.id,
    kind: row.kind,
    startUtcMs: row.start_at.getTime(),
    endUtcMs: row.end_at.getTime(),
  }))
  return fenetresOuvertes(timezone, cycle, calendarExceptions, from, to)
}

function intersectWindow(window: Window, fromMs: number, toMs: number): Window | null {
  const startUtcMs = Math.max(window.startUtcMs, fromMs)
  const endUtcMs = Math.min(window.endUtcMs, toMs)
  return endUtcMs > startUtcMs ? { startUtcMs, endUtcMs } : null
}

export type StatutApercu = 'OUVERT' | 'FERME' | 'ZERO' | 'INCONNU'

export interface IntervalleApercu {
  startAt: string
  endAt: string
  status: StatutApercu
  headcount: number | null
}

export async function apercuJourAdmin(
  pool: Pool,
  input: { acteurId: string; sectionId: string; resourceId: string; poolId: string; date: string },
): Promise<{ date: string; timezone: string; slots: { slotId: string; intervals: IntervalleApercu[] }[] }> {
  return enTransaction(pool, async client => {
    await controlerDroitScope(client, input.acteurId, 'admin.calendar.read', { kind: 'section', refId: input.sectionId })
    const context = await client.query<{ timezone: string }>(
      `SELECT s.timezone FROM section sec JOIN site s ON s.id = sec.site_id
       JOIN resource r ON r.section_id = sec.id
       WHERE sec.id = $1 AND r.id = $2`,
      [input.sectionId, input.resourceId],
    )
    const timezone = context.rows[0]?.timezone
    if (!timezone) throw new ErreurCommandePlanning('NOT_FOUND', 'ressource hors de la section')
    const poolAccess = await client.query(
      `SELECT 1 FROM workforce_pool wp WHERE wp.id = $1 AND wp.section_id = $2
       UNION SELECT 1 FROM workforce_pool_section wps WHERE wps.pool_id = $1 AND wps.section_id = $2`,
      [input.poolId, input.sectionId],
    )
    if (!poolAccess.rows[0]) throw new ErreurCommandePlanning('FORBIDDEN', 'groupe d’effectif hors périmètre')
    const [year, month, day] = input.date.split('-').map(Number)
    const startResolution = localVersUtc(timezone, { year: year!, month: month!, day: day!, hour: 0, minute: 0 })
    const next = new Date(Date.UTC(year!, month! - 1, day! + 1))
    const endResolution = localVersUtc(timezone, {
      year: next.getUTCFullYear(),
      month: next.getUTCMonth() + 1,
      day: next.getUTCDate(),
      hour: 0,
      minute: 0,
    })
    if (!startResolution.ok || !endResolution.ok) {
      throw new ErreurCommandePlanning('INVALID_CONTENT', 'journée locale ambiguë ou inexistante')
    }
    const dayStart = startResolution.utcMs
    const dayEnd = endResolution.utcMs
    const resourceAssignments = await client.query<AssignmentRow>(
      `SELECT calendar_id, cycle_id, from_at, to_at FROM calendar_assignment
       WHERE resource_id = $1 AND from_at < $3 AND to_at > $2 ORDER BY from_at`,
      [input.resourceId, new Date(dayStart), new Date(dayEnd)],
    )
    const poolAssignments = await client.query<AssignmentRow>(
      `SELECT calendar_id, cycle_id, from_at, to_at FROM calendar_assignment
       WHERE pool_id = $1 AND from_at < $3 AND to_at > $2 ORDER BY from_at`,
      [input.poolId, new Date(dayStart), new Date(dayEnd)],
    )
    const staffing = await client.query<{ start_at: Date; end_at: Date; headcount: number }>(
      'SELECT start_at, end_at, headcount FROM staffing_window WHERE pool_id = $1 AND start_at < $3 AND end_at > $2 ORDER BY start_at',
      [input.poolId, new Date(dayStart), new Date(dayEnd)],
    )
    const capacityWindows: (Window & { headcount: number })[] = []
    for (const window of staffing.rows) {
      const from = window.start_at.getTime()
      const to = window.end_at.getTime()
      if (poolAssignments.rows.length === 0) {
        const clipped = intersectWindow({ startUtcMs: from, endUtcMs: to }, dayStart, dayEnd)
        if (clipped) capacityWindows.push({ ...clipped, headcount: window.headcount })
        continue
      }
      for (const assignment of poolAssignments.rows) {
        const open = await ouverturesAffectation(client, timezone, assignment, Math.max(dayStart, from), Math.min(dayEnd, to))
        for (const windowOpen of open) {
          const clipped = intersectWindow(windowOpen, Math.max(dayStart, from), Math.min(dayEnd, to))
          if (clipped) capacityWindows.push({ ...clipped, headcount: window.headcount })
        }
      }
    }
    const resourceOpen: Window[] = []
    for (const assignment of resourceAssignments.rows) {
      resourceOpen.push(...await ouverturesAffectation(client, timezone, assignment, dayStart, dayEnd))
    }
    const open = fusionner(resourceOpen)
    const slots = await client.query<{ id: string }>(
      'SELECT id FROM resource_slot WHERE resource_id = $1 ORDER BY label, id',
      [input.resourceId],
    )
    const boundaries = new Set<number>([dayStart, dayEnd])
    for (const window of [...open, ...capacityWindows]) {
      if (window.startUtcMs > dayStart && window.startUtcMs < dayEnd) boundaries.add(window.startUtcMs)
      if (window.endUtcMs > dayStart && window.endUtcMs < dayEnd) boundaries.add(window.endUtcMs)
    }
    for (const assignment of [...resourceAssignments.rows, ...poolAssignments.rows]) {
      for (const value of [assignment.from_at.getTime(), assignment.to_at.getTime()]) {
        if (value > dayStart && value < dayEnd) boundaries.add(value)
      }
    }
    for (const window of staffing.rows) {
      for (const value of [window.start_at.getTime(), window.end_at.getTime()]) {
        if (value > dayStart && value < dayEnd) boundaries.add(value)
      }
    }
    const ordered = [...boundaries].sort((a, b) => a - b)
    const intervals: IntervalleApercu[] = []
    for (let index = 0; index < ordered.length - 1; index += 1) {
      const start = ordered[index]!
      const end = ordered[index + 1]!
      const middle = (start + end) / 2
      const assigned = resourceAssignments.rows.some(row => row.from_at.getTime() <= middle && row.to_at.getTime() > middle)
      const isOpen = open.some(window => window.startUtcMs <= middle && window.endUtcMs > middle)
      const capacity = capacityWindows.find(window => window.startUtcMs <= middle && window.endUtcMs > middle)
      const status: StatutApercu = !assigned || (isOpen && !capacity)
        ? 'INCONNU'
        : !isOpen
          ? 'FERME'
          : capacity!.headcount === 0
            ? 'ZERO'
            : 'OUVERT'
      const headcount = status === 'OUVERT' || status === 'ZERO' ? capacity!.headcount : null
      const previous = intervals[intervals.length - 1]
      if (previous && previous.status === status && previous.headcount === headcount && Date.parse(previous.endAt) === start) {
        previous.endAt = new Date(end).toISOString()
      } else {
        intervals.push({ startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), status, headcount })
      }
    }
    return {
      date: input.date,
      timezone,
      slots: slots.rows.map(slot => ({ slotId: slot.id, intervals })),
    }
  })
}
