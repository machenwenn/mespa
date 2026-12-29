import {
  ajouterExceptionCalendrierAdmin,
  affecterCalendrierAdmin,
  creerCalendrierAdmin,
  creerEffectifAdmin,
  creerGroupeAlternativesAdmin,
  creerRessourceAdmin,
  partagerEffectifAdmin,
  type CommandeAdminBase,
} from '@mespa/persistence'
import type { Pool } from 'pg'

import {
  H,
  ORIGINE_MS,
  atelierManifest,
  iso,
  localToIso,
  stableUuid,
  type E2EWorld,
} from './e2e-02-types'

export function commandBase(world: E2EWorld, actorId: string, key: string, reason: string): CommandeAdminBase {
  return {
    acteurId: actorId,
    correlationId: stableUuid(atelierManifest.idNamespace, `correlation:${key}`),
    cleIdempotence: stableUuid(atelierManifest.idNamespace, `idempotency:${key}`),
    reason,
    at: new Date(ORIGINE_MS),
  }
}

export async function prepareAtelierReferences(pool: Pool, world: E2EWorld): Promise<void> {
  for (const machine of atelierManifest.machines) {
    if (world.machines[machine.key]) continue
    const resource = await creerRessourceAdmin(pool, commandBase(world, world.adminId, `machine:${machine.key}`, `Machine ${machine.key} ATELIER`), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: `Machine ${machine.key} ATELIER`,
      sectionId: world.sections[machine.sectionKey].id,
      code: machine.code,
      resourceKind: 'machine',
      slots: [{ label: machine.slotLabel, initialSetupKey: machine.initialSetupKey }],
    })
    const calendar = await creerCalendrierAdmin(pool, commandBase(world, world.adminId, `calendar:${machine.key}`, `Calendrier ${machine.key} ATELIER`), {
      schemaVersion: 1,
      kind: 'calendar.create',
      reason: `Calendrier ${machine.key} ATELIER`,
      siteId: world.siteId,
      label: `Calendrier ${machine.key}`,
      cycles: [{ label: 'Continu', shifts: [{ daysOfWeek: [1, 2, 3, 4, 5, 6, 7], startLocal: '00:00', endLocal: '00:00' }] }],
      exceptions: [],
    })
    await affecterCalendrierAdmin(pool, commandBase(world, world.adminId, `assign:${machine.key}`, `Affectation ${machine.key} ATELIER`), {
      schemaVersion: 1,
      kind: 'calendar.assign',
      reason: `Affectation ${machine.key} ATELIER`,
      calendarId: calendar.calendarId,
      cycleId: calendar.cycleIds[0]!,
      resourceId: resource.resourceId,
      fromAt: iso(-H),
      toAt: iso(atelierManifest.horizonSeconds + 86400),
    })
    world.machines[machine.key] = {
      resourceId: resource.resourceId,
      slotId: resource.slotIds[0]!,
      calendarId: calendar.calendarId,
      cycleId: calendar.cycleIds[0]!,
    }
  }
  for (const group of atelierManifest.resourceGroups) {
    if (world.resourceGroups[group.key]) continue
    const created = await creerGroupeAlternativesAdmin(pool, commandBase(world, world.adminId, `group:${group.key}`, `Groupe ${group.key} ATELIER`), {
      schemaVersion: 1,
      kind: 'resource-group.create',
      reason: `Groupe ${group.key} ATELIER`,
      sectionId: world.sections[group.sectionKey].id,
      code: group.code,
      slotIds: group.machineKeys.map(key => world.machines[key]!.slotId),
    })
    world.resourceGroups[group.key] = { id: created.groupId, sectionKey: group.sectionKey }
  }
  for (const workforce of atelierManifest.workforcePools) {
    if (!world.pools[workforce.key]) {
      const created = await creerEffectifAdmin(pool, commandBase(world, world.adminId, `pool:${workforce.key}`, `Effectif ${workforce.key} ATELIER`), {
        schemaVersion: 1,
        kind: 'workforce.create',
        reason: `Effectif ${workforce.key} ATELIER`,
        sectionId: world.sections[workforce.ownerSectionKey].id,
        code: workforce.code,
        windows: atelierManifest.staffingWindows.filter(window => window.poolKey === workforce.key).map(window => ({
          startAt: localToIso(window.startLocal),
          endAt: localToIso(window.endLocal),
          headcount: window.headcount,
        })),
      })
      world.pools[workforce.key] = { id: created.poolId, ownerSectionKey: workforce.ownerSectionKey }
    }
    for (const sectionKey of workforce.sharedSectionKeys) {
      await partagerEffectifAdmin(pool, commandBase(world, world.adminId, `share:${workforce.key}:${sectionKey}`, `Partage ${workforce.key} vers ${sectionKey}`), {
        schemaVersion: 1,
        kind: 'workforce.share',
        reason: `Partage ${workforce.key} vers ${sectionKey}`,
        poolId: world.pools[workforce.key]!.id,
        sectionId: world.sections[sectionKey].id,
      })
    }
  }
  for (const maintenance of atelierManifest.maintenances) {
    await ajouterExceptionCalendrierAdmin(pool, commandBase(world, world.adminId, `maintenance:${maintenance.key}`, maintenance.label), {
      schemaVersion: 1,
      kind: 'calendar.exception',
      reason: maintenance.label,
      calendarId: world.machines[maintenance.machineKey]!.calendarId,
      exception: {
        kind: maintenance.kind,
        startAt: maintenance.startAt,
        endAt: maintenance.endAt,
        label: maintenance.label,
      },
    })
  }
}
