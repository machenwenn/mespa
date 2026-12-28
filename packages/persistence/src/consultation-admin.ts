import type { ScopeRef } from '@mespa/application'
import type { Pool } from 'pg'

import { controlerDroitScope, permissionsEffectivesScope } from './autorisations.js'
import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'
import { listerUtilisateursAdmin } from './utilisateurs.js'

export async function lireConsoleAdministration(
  pool: Pool,
  input: { acteurId: string; sectionId?: string; siteId?: string },
) {
  const askedScope: ScopeRef = input.sectionId
    ? { kind: 'section', refId: input.sectionId }
    : input.siteId
      ? { kind: 'site', refId: input.siteId }
      : { kind: 'global', refId: '00000000-0000-0000-0000-000000000000' }
  const data = await enTransaction(pool, async client => {
    await controlerDroitScope(client, input.acteurId, 'admin.organization.read', askedScope)
    const permissions = await permissionsEffectivesScope(client, input.acteurId, askedScope)
    const siteId = input.siteId ?? (input.sectionId
      ? (await client.query<{ site_id: string }>('SELECT site_id FROM section WHERE id = $1', [input.sectionId])).rows[0]?.site_id ?? null
      : null)
    const sites = await client.query<{ id: string; code: string; timezone: string; disabled_at: Date | null }>(
      `SELECT id, code, timezone, disabled_at FROM site
       WHERE ($1::uuid IS NULL OR id = $1) ORDER BY code`,
      [siteId],
    )
    const sections = await client.query<{ id: string; site_id: string; code: string; name: string; lock_version: number; disabled_at: Date | null }>(
      `SELECT id, site_id, code, name, lock_version, disabled_at FROM section
       WHERE ($1::uuid IS NULL OR id = $1) AND ($2::uuid IS NULL OR site_id = $2)
       ORDER BY code, id`,
      [input.sectionId ?? null, siteId],
    )
    const resources = await client.query<{
      id: string
      section_id: string
      code: string
      kind: string
      lock_version: number
      disabled_at: Date | null
      valid_from: Date | null
      valid_to: Date | null
      slots: { id: string; label: string; disabledAt: string | null }[] | null
    }>(
      `SELECT r.id, r.section_id, r.code, r.kind, r.lock_version, r.disabled_at, r.valid_from, r.valid_to,
         (SELECT json_agg(json_build_object('id', sl.id, 'label', sl.label, 'disabledAt', sl.disabled_at) ORDER BY sl.label, sl.id)
          FROM resource_slot sl WHERE sl.resource_id = r.id) AS slots
       FROM resource r JOIN section sec ON sec.id = r.section_id
       WHERE ($1::uuid IS NULL OR r.section_id = $1) AND ($2::uuid IS NULL OR sec.site_id = $2)
       ORDER BY r.code, r.id`,
      [input.sectionId ?? null, siteId],
    )
    const groups = await client.query<{ id: string; section_id: string; code: string; disabled_at: Date | null; slot_ids: string[] | null }>(
      `SELECT g.id, g.section_id, g.code, g.disabled_at,
         (SELECT json_agg(m.slot_id ORDER BY m.slot_id) FROM resource_group_slot m WHERE m.group_id = g.id) AS slot_ids
       FROM resource_group g JOIN section sec ON sec.id = g.section_id
       WHERE ($1::uuid IS NULL OR g.section_id = $1) AND ($2::uuid IS NULL OR sec.site_id = $2)
       ORDER BY g.code`,
      [input.sectionId ?? null, siteId],
    )
    const calendars = await client.query<{ id: string; site_id: string; label: string; disabled_at: Date | null }>(
      `SELECT id, site_id, label, disabled_at FROM calendar
       WHERE ($1::uuid IS NULL OR site_id = $1) AND ($2::uuid IS NULL OR EXISTS (
         SELECT 1 FROM calendar_assignment a JOIN resource r ON r.id = a.resource_id
         WHERE a.calendar_id = calendar.id AND r.section_id = $2
       ) OR EXISTS (
         SELECT 1 FROM calendar_assignment a JOIN workforce_pool wp ON wp.id = a.pool_id
         WHERE a.calendar_id = calendar.id AND wp.section_id = $2
       ) OR EXISTS (
         SELECT 1 FROM calendar_assignment a JOIN workforce_pool_section wps ON wps.pool_id = a.pool_id
         WHERE a.calendar_id = calendar.id AND wps.section_id = $2
       )) ORDER BY label`,
      [siteId, input.sectionId ?? null],
    )
    const calendarIds = input.sectionId ? calendars.rows.map(calendar => calendar.id) : null
    const cycles = await client.query<{ id: string; calendar_id: string; label: string; days_of_week: number[]; start_local: string; end_local: string }>(
      `SELECT cy.id, cy.calendar_id, cy.label, sh.days_of_week, sh.start_local, sh.end_local
       FROM calendar_cycle cy JOIN calendar c ON c.id = cy.calendar_id
       JOIN calendar_shift sh ON sh.cycle_id = cy.id
       WHERE ($1::uuid IS NULL OR c.site_id = $1)
         AND ($2::uuid[] IS NULL OR cy.calendar_id = ANY($2::uuid[]))
       ORDER BY cy.label, sh.id`,
      [siteId, calendarIds],
    )
    const exceptions = await client.query<{ id: string; calendar_id: string; kind: string; start_at: Date; end_at: Date; label: string }>(
      `SELECT e.id, e.calendar_id, e.kind, e.start_at, e.end_at, e.label
       FROM calendar_exception e JOIN calendar c ON c.id = e.calendar_id
       WHERE ($1::uuid IS NULL OR c.site_id = $1)
         AND ($2::uuid[] IS NULL OR e.calendar_id = ANY($2::uuid[]))
       ORDER BY e.start_at`,
      [siteId, calendarIds],
    )
    const assignments = await client.query<{
      id: string
      calendar_id: string
      cycle_id: string
      resource_id: string | null
      pool_id: string | null
      from_at: Date
      to_at: Date
    }>(
      `SELECT a.id, a.calendar_id, a.cycle_id, a.resource_id, a.pool_id, a.from_at, a.to_at
       FROM calendar_assignment a JOIN calendar c ON c.id = a.calendar_id
       WHERE ($1::uuid IS NULL OR c.site_id = $1)
         AND ($2::uuid[] IS NULL OR a.calendar_id = ANY($2::uuid[]))
       ORDER BY a.from_at`,
      [siteId, calendarIds],
    )
    const pools = await client.query<{ id: string; section_id: string; code: string; disabled_at: Date | null }>(
      `SELECT wp.id, wp.section_id, wp.code, wp.disabled_at FROM workforce_pool wp
       WHERE ($1::uuid IS NULL OR wp.section_id = $1 OR EXISTS (
         SELECT 1 FROM workforce_pool_section wps WHERE wps.pool_id = wp.id AND wps.section_id = $1
       )) AND ($2::uuid IS NULL OR EXISTS (
         SELECT 1 FROM section sec WHERE sec.id = wp.section_id AND sec.site_id = $2
       ) OR EXISTS (
         SELECT 1 FROM workforce_pool_section wps JOIN section sec ON sec.id = wps.section_id
         WHERE wps.pool_id = wp.id AND sec.site_id = $2
       )) ORDER BY wp.code`,
      [input.sectionId ?? null, siteId],
    )
    const staffing = await client.query<{ id: string; pool_id: string; start_at: Date; end_at: Date; headcount: number }>(
      `SELECT sw.id, sw.pool_id, sw.start_at, sw.end_at, sw.headcount
       FROM staffing_window sw JOIN workforce_pool wp ON wp.id = sw.pool_id
       WHERE ($1::uuid IS NULL OR wp.section_id = $1 OR EXISTS (
         SELECT 1 FROM workforce_pool_section wps WHERE wps.pool_id = wp.id AND wps.section_id = $1
       )) AND ($2::uuid IS NULL OR EXISTS (
         SELECT 1 FROM section sec WHERE sec.id = wp.section_id AND sec.site_id = $2
       ) OR EXISTS (
         SELECT 1 FROM workforce_pool_section wps JOIN section sec ON sec.id = wps.section_id
         WHERE wps.pool_id = wp.id AND sec.site_id = $2
       )) ORDER BY sw.start_at`,
      [input.sectionId ?? null, siteId],
    )
    const revisions = await client.query<{
      article_id: string
      article_code: string
      unit: string
      article_revision_id: string
      revision_code: string
      revision_version: number
      routing_id: string | null
      routing_code: string | null
      routing_version: number | null
      status: string | null
      lock_version: number | null
    }>(
      `SELECT a.id AS article_id, a.code AS article_code, a.unit,
         ar.id AS article_revision_id, ar.code AS revision_code, ar.version AS revision_version,
         g.id AS routing_id, g.code AS routing_code, g.version AS routing_version, g.status, g.lock_version
       FROM article a JOIN article_revision ar ON ar.article_id = a.id
       LEFT JOIN routing g ON g.article_revision_id = ar.id
       WHERE ($1::uuid IS NULL OR a.site_id = $1) AND ($2::uuid IS NULL OR EXISTS (
         SELECT 1 FROM routing g2
         JOIN routing_step rs ON rs.routing_id = g2.id
         JOIN routing_step_slot rss ON rss.step_id = rs.id
         JOIN resource_slot sl ON sl.id = rss.slot_id
         JOIN resource r ON r.id = sl.resource_id
         WHERE g2.article_revision_id = ar.id AND r.section_id = $2
       ) OR EXISTS (
         SELECT 1 FROM routing g2
         JOIN routing_step rs ON rs.routing_id = g2.id
         JOIN routing_step_group rsg ON rsg.step_id = rs.id
         JOIN resource_group rg ON rg.id = rsg.group_id
         WHERE g2.article_revision_id = ar.id AND rg.section_id = $2
       ) OR EXISTS (
         SELECT 1 FROM work_order w WHERE w.article_revision_id = ar.id AND w.section_id = $2
       ))
       ORDER BY a.code, ar.version DESC, g.version DESC`,
      [siteId, input.sectionId ?? null],
    )
    const profiles = permissions.includes('aps.profile.read')
      ? await client.query<{ id: string; section_id: string; code: string; version: number; frozen_until_seconds: number; limited_until_seconds: number; created_at: Date }>(
          `SELECT sp.id, sp.section_id, sp.code, sp.version, sp.frozen_until_seconds, sp.limited_until_seconds, sp.created_at
           FROM scheduling_profile sp JOIN section sec ON sec.id = sp.section_id
           WHERE ($1::uuid IS NULL OR sp.section_id = $1) AND ($2::uuid IS NULL OR sec.site_id = $2)
           ORDER BY sp.created_at, sp.id`,
          [input.sectionId ?? null, siteId],
        )
      : { rows: [] as { id: string; section_id: string; code: string; version: number; frozen_until_seconds: number; limited_until_seconds: number; created_at: Date }[] }
    const simulations = permissions.includes('aps.read')
      ? await client.query<{ id: string; section_id: string; label: string; cycle: string; updated_at: Date }>(
          `SELECT s.id, s.section_id, s.label, s.cycle, s.updated_at FROM simulation s
           JOIN section sec ON sec.id = s.section_id
           WHERE ($1::uuid IS NULL OR s.section_id = $1) AND ($2::uuid IS NULL OR sec.site_id = $2)
           ORDER BY s.updated_at DESC LIMIT 50`,
          [input.sectionId ?? null, siteId],
        )
      : { rows: [] as { id: string; section_id: string; label: string; cycle: string; updated_at: Date }[] }
    const audit = permissions.includes('admin.audit.read')
      ? await client.query<{ id: string; occurred_at: Date; actor_id: string | null; action: string; entity: string; result: string; motive: string; scope: string }>(
          `SELECT id, occurred_at, actor_id, action, entity, result, motive, scope FROM audit_event
           WHERE ($1::text IS NULL OR scope = $1 OR (
             ($2::uuid IS NOT NULL AND $3::uuid IS NULL AND scope IN (
               SELECT 'section:' || id FROM section WHERE site_id = $2
               UNION
               SELECT 'resource:' || r.id FROM resource r JOIN section sec ON sec.id = r.section_id WHERE sec.site_id = $2
             )) OR ($3::uuid IS NOT NULL AND scope IN (
               SELECT 'resource:' || id FROM resource WHERE section_id = $3
             ))
           )) ORDER BY id DESC LIMIT 100`,
          [
            input.sectionId ? `section:${input.sectionId}` : input.siteId ? `site:${input.siteId}` : null,
            siteId,
            input.sectionId ?? null,
          ],
        )
      : { rows: [] as { id: string; occurred_at: Date; actor_id: string | null; action: string; entity: string; result: string; motive: string; scope: string }[] }
    return {
      permissions,
      sites: sites.rows.map(row => ({ id: row.id, code: row.code, timezone: row.timezone, disabledAt: row.disabled_at?.toISOString() ?? null })),
      sections: sections.rows.map(row => ({
        id: row.id,
        siteId: row.site_id,
        code: row.code,
        name: row.name,
        lockVersion: row.lock_version,
        disabledAt: row.disabled_at?.toISOString() ?? null,
      })),
      resources: resources.rows.map(row => ({
        id: row.id,
        sectionId: row.section_id,
        code: row.code,
        kind: row.kind,
        lockVersion: row.lock_version,
        disabledAt: row.disabled_at?.toISOString() ?? null,
        validFrom: row.valid_from?.toISOString() ?? null,
        validTo: row.valid_to?.toISOString() ?? null,
        slots: row.slots ?? [],
      })),
      groups: groups.rows.map(row => ({
        id: row.id,
        sectionId: row.section_id,
        code: row.code,
        disabledAt: row.disabled_at?.toISOString() ?? null,
        slotIds: row.slot_ids ?? [],
      })),
      calendars: calendars.rows.map(calendar => ({
        id: calendar.id,
        siteId: calendar.site_id,
        label: calendar.label,
        disabledAt: calendar.disabled_at?.toISOString() ?? null,
        cycles: cycles.rows.filter(cycle => cycle.calendar_id === calendar.id).map(cycle => ({
          id: cycle.id,
          label: cycle.label,
          daysOfWeek: cycle.days_of_week,
          startLocal: cycle.start_local,
          endLocal: cycle.end_local,
        })),
        exceptions: exceptions.rows.filter(exception => exception.calendar_id === calendar.id).map(exception => ({
          id: exception.id,
          kind: exception.kind,
          startAt: exception.start_at.toISOString(),
          endAt: exception.end_at.toISOString(),
          label: exception.label,
        })),
        assignments: assignments.rows.filter(assignment => assignment.calendar_id === calendar.id).map(assignment => ({
          id: assignment.id,
          cycleId: assignment.cycle_id,
          resourceId: assignment.resource_id,
          poolId: assignment.pool_id,
          fromAt: assignment.from_at.toISOString(),
          toAt: assignment.to_at.toISOString(),
        })),
      })),
      pools: pools.rows.map(pool => ({
        id: pool.id,
        sectionId: pool.section_id,
        code: pool.code,
        disabledAt: pool.disabled_at?.toISOString() ?? null,
        windows: staffing.rows.filter(window => window.pool_id === pool.id).map(window => ({
          id: window.id,
          startAt: window.start_at.toISOString(),
          endAt: window.end_at.toISOString(),
          headcount: window.headcount,
        })),
      })),
      revisions: revisions.rows.map(row => ({
        articleId: row.article_id,
        articleCode: row.article_code,
        unit: row.unit,
        articleRevisionId: row.article_revision_id,
        revisionCode: row.revision_code,
        revisionVersion: row.revision_version,
        routingId: row.routing_id,
        routingCode: row.routing_code,
        routingVersion: row.routing_version,
        status: row.status,
        lockVersion: row.lock_version,
      })),
      profiles: profiles.rows.map(row => ({
        id: row.id,
        sectionId: row.section_id,
        code: row.code,
        version: row.version,
        zones: { frozenUntilSeconds: row.frozen_until_seconds, limitedUntilSeconds: row.limited_until_seconds },
        createdAt: row.created_at.toISOString(),
      })),
      simulations: simulations.rows.map(row => ({
        id: row.id,
        sectionId: row.section_id,
        label: row.label,
        cycle: row.cycle,
        updatedAt: row.updated_at.toISOString(),
      })),
      audit: audit.rows.map(row => ({
        id: row.id,
        occurredAt: row.occurred_at.toISOString(),
        actorId: row.actor_id,
        action: row.action,
        entity: row.entity,
        result: row.result,
        motive: row.motive,
        scope: row.scope,
      })),
    }
  })
  const users = data.permissions.includes('admin.users')
    ? await listerUtilisateursAdmin(pool, input.acteurId, input.sectionId, input.siteId)
    : []
  return { ...data, users }
}

export async function lireResourceAdministration(
  pool: Pool,
  input: { acteurId: string; resourceId: string },
) {
  return enTransaction(pool, async client => {
    const target = await client.query<{
      id: string
      section_id: string
      code: string
      kind: string
      lock_version: number
      disabled_at: Date | null
      valid_from: Date | null
      valid_to: Date | null
      site_id: string
      site_code: string
      timezone: string
      section_code: string
      section_name: string
    }>(
      `SELECT r.id, r.section_id, r.code, r.kind, r.lock_version, r.disabled_at, r.valid_from, r.valid_to,
         s.id AS site_id, s.code AS site_code, s.timezone, sec.code AS section_code, sec.name AS section_name
       FROM resource r
       JOIN section sec ON sec.id = r.section_id
       JOIN site s ON s.id = sec.site_id
       WHERE r.id = $1`,
      [input.resourceId],
    )
    const row = target.rows[0]
    if (!row) throw new ErreurCommandePlanning('NOT_FOUND', 'ressource introuvable')
    const askedScope: ScopeRef = { kind: 'resource', refId: input.resourceId }
    await controlerDroitScope(client, input.acteurId, 'admin.organization.read', askedScope)
    const permissions = await permissionsEffectivesScope(client, input.acteurId, askedScope)
    const slots = await client.query<{ id: string; label: string; disabled_at: Date | null; lock_version: number }>(
      'SELECT id, label, disabled_at, lock_version FROM resource_slot WHERE resource_id = $1 ORDER BY label, id',
      [input.resourceId],
    )
    const audit = permissions.includes('admin.audit.read')
      ? await client.query<{ id: string; occurred_at: Date; action: string; entity: string; result: string; motive: string; scope: string }>(
          `SELECT id, occurred_at, action, entity, result, motive, scope FROM audit_event
           WHERE scope = $1 ORDER BY id DESC LIMIT 100`,
          [`resource:${input.resourceId}`],
        )
      : { rows: [] as { id: string; occurred_at: Date; action: string; entity: string; result: string; motive: string; scope: string }[] }
    return {
      permissions,
      site: { id: row.site_id, code: row.site_code, timezone: row.timezone },
      section: { id: row.section_id, code: row.section_code, name: row.section_name },
      resource: {
        id: row.id,
        code: row.code,
        kind: row.kind,
        lockVersion: row.lock_version,
        disabledAt: row.disabled_at?.toISOString() ?? null,
        validFrom: row.valid_from?.toISOString() ?? null,
        validTo: row.valid_to?.toISOString() ?? null,
        slots: slots.rows.map(slot => ({
          id: slot.id,
          label: slot.label,
          disabledAt: slot.disabled_at?.toISOString() ?? null,
          lockVersion: slot.lock_version,
        })),
      },
      audit: audit.rows.map(event => ({
        id: event.id,
        occurredAt: event.occurred_at.toISOString(),
        action: event.action,
        entity: event.entity,
        result: event.result,
        motive: event.motive,
        scope: event.scope,
      })),
    }
  })
}
