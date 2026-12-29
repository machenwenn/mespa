import type { Browser } from '@playwright/test'

import { attribuerRoleAdmin } from '@mespa/persistence'

import { Authenticator, AdminUI } from './e2e-02-ui'
import { commandBase } from './e2e-02-fixtures'
import type { E2ERuntime } from './e2e-02-runtime'
import type { ScenarioContext } from './e2e-02-scenario-types'
import { openPlanning } from './e2e-02-planning-ui'
import {
  H,
  atelierManifest,
  iso,
  staffingLines,
  type E2EWorld,
  type MachineWorld,
} from './e2e-02-types'

export function emptyWorld(): E2EWorld {
  return {
    siteId: '', adminId: '', schedulerAId: '', schedulerBId: '', schedulerCId: '', readerId: '',
    sections: {} as E2EWorld['sections'], machines: {}, resourceGroups: {}, pools: {}, routings: {}, orders: {},
  }
}

export async function createBasicScenario(
  runtime: E2ERuntime,
  browserA: Browser,
  browserB: Browser,
  profile: 'MICRO' | 'ATELIER',
  record: (key: string, value: unknown) => void,
): Promise<ScenarioContext> {
  const world = emptyWorld()
  const adminContext = await browserA.newContext({ locale: 'fr-FR', timezoneId: 'Europe/Paris' })
  const contextA = await browserA.newContext({ locale: 'fr-FR', timezoneId: 'Europe/Paris' })
  const contextB = await browserB.newContext({ locale: 'fr-FR', timezoneId: 'Europe/Paris' })
  const adminPage = await adminContext.newPage()
  const pageA = await contextA.newPage()
  const pageB = await contextB.newPage()
  const errors: string[] = []
  for (const page of [adminPage, pageA, pageB]) page.on('pageerror', error => errors.push(error.message))
  adminPage.on('dialog', dialog => dialog.accept())
  const auth = new Authenticator(runtime)
  const admin = await auth.bootstrap(adminPage, 'admin-e2e@example.invalid', 'SITE-E2E')
  world.adminId = admin.userId
  world.siteId = admin.siteId
  const ui = new AdminUI(adminPage)
  for (const section of atelierManifest.sections) {
    await ui.setFields(ui.card('Créer une section'), {
      siteId: 'SITE-E2E — Europe/Paris', code: section.code, name: section.name,
      reason: `Création navigateur ${section.code}`,
    })
    const result = await ui.submit<{ sectionId: string; profileId: string }>('Créer une section')
    world.sections[section.key] = { id: result.sectionId, profileId: result.profileId }
  }
  const users = [
    ['schedulerAId', 'ordonnanceur-a-e2e@example.invalid', 'Ordonnanceur A E2E', 'ordonnanceur', 'A'],
    ['schedulerBId', 'ordonnanceur-b-e2e@example.invalid', 'Ordonnanceur B E2E', 'ordonnanceur', 'A'],
    ['schedulerCId', 'ordonnanceur-c-e2e@example.invalid', 'Ordonnanceur C E2E', 'ordonnanceur', 'B'],
    ['readerId', 'lecteur-e2e@example.invalid', 'Lecteur E2E', 'lecteur', 'A'],
  ] as const
  for (const [field, email, displayName, roleCode, sectionKey] of users) {
    await ui.setFields(ui.card('Créer un utilisateur'), {
      email, displayName, password: runtime.userPassword,
      roleCode: roleCode === 'ordonnanceur' ? 'Ordonnanceur' : 'Lecteur',
      scope: `Section — ${atelierManifest.sections.find(section => section.key === sectionKey)!.code}`,
      reason: `Création ${roleCode} ${sectionKey} E2E`,
    })
    const created = await ui.submit<{ userId: string }>('Créer un utilisateur')
    world[field] = created.userId
  }
  if (profile === 'ATELIER') {
    const version = await runtime.pool.query<{ lock_version: number }>(
      'SELECT lock_version FROM mespa_user WHERE id = $1',
      [world.schedulerCId],
    )
    await attribuerRoleAdmin(runtime.pool, commandBase(world, world.adminId, 'role:schedulerC:read:A', 'Lecture des engagements partagés A par le responsable B'), {
      schemaVersion: 1,
      kind: 'user.role.grant',
      reason: 'Lecture des engagements partagés A par le responsable B',
      userId: world.schedulerCId,
      expectedVersion: version.rows[0]!.lock_version,
      roleCode: 'lecteur',
      scope: { kind: 'section', refId: world.sections.A.id },
    })
    record('sharedSectionReadRole', { userId: world.schedulerCId, sectionId: world.sections.A.id, role: 'lecteur' })
  }
  const createMachine = async (key: 'A-M1' | 'A-M2' | 'B-M1') => {
    const definition = atelierManifest.machines.find(machine => machine.key === key)!
    await ui.setFields(ui.card('Créer une machine et ses slots'), {
      sectionId: `${definition.sectionKey === 'A' ? 'ATELIER-A' : 'ATELIER-B'} — ${definition.sectionKey === 'A' ? 'Atelier A ATELIER' : 'Atelier B ATELIER'}`,
      code: definition.code,
      resourceKind: 'Machine',
      slots: `${definition.slotLabel}|${definition.initialSetupKey}`,
      reason: `Création navigateur ${key}`,
    })
    const resource = await ui.submit<{ resourceId: string; slotIds: string[] }>('Créer une machine et ses slots')
    const calendarLabel = `Calendrier ${key}`
    await ui.setFields(ui.card('Créer un calendrier'), {
      siteId: 'SITE-E2E — Europe/Paris', label: calendarLabel,
      cycles: 'Continu|1,2,3,4,5,6,7|00:00|00:00', reason: `Horaires ${key} E2E`,
    })
    const calendar = await ui.submit<{ calendarId: string; cycleIds: string[] }>('Créer un calendrier')
    await ui.setFields(ui.card('Affecter un calendrier'), {
      calendarId: calendarLabel, cycleId: `${calendarLabel} — Continu`, targetType: 'Ressource', target: `${definition.code} (v1)`,
      fromAt: iso(-H), toAt: iso(atelierManifest.horizonSeconds + 86400), reason: `Affectation ${key} E2E`,
    })
    await ui.submit('Affecter un calendrier')
    const machine: MachineWorld = {
      resourceId: resource.resourceId, slotId: resource.slotIds[0]!, calendarId: calendar.calendarId, cycleId: calendar.cycleIds[0]!,
    }
    world.machines[key] = machine
  }
  await createMachine('A-M1')
  await createMachine('A-M2')
  await createMachine('B-M1')
  const createGroup = async (key: string, sectionKey: 'A' | 'B', machineKeys: string[]) => {
    await ui.setFields(ui.card('Créer un groupe d’alternatives'), {
      sectionId: `${sectionKey === 'A' ? 'ATELIER-A' : 'ATELIER-B'} — ${sectionKey === 'A' ? 'Atelier A ATELIER' : 'Atelier B ATELIER'}`,
      code: key,
      slotIds: machineKeys.map(machineKey => {
        const machine = atelierManifest.machines.find(candidate => candidate.key === machineKey)!
        return `${machine.code} — ${machine.slotLabel}`
      }),
      reason: `Groupe ${key} E2E`,
    })
    const group = await ui.submit<{ groupId: string }>('Créer un groupe d’alternatives')
    world.resourceGroups[key] = { id: group.groupId, sectionKey }
  }
  await createGroup('G-A-1', 'A', ['A-M1', 'A-M2'])
  if (profile === 'MICRO') await createGroup('G-B-1', 'B', ['B-M1'])
  const createPool = async (key: 'P1' | 'P2', sectionKey: 'A' | 'B') => {
    const windows = profile === 'ATELIER' && key === 'P1'
      ? staffingLines('P1')
      : [
          `${iso(0)}|${iso(24 * H)}|8`,
          `${iso(24 * H)}|${iso(48 * H)}|5`,
          `${iso(48 * H)}|${iso(atelierManifest.horizonSeconds)}|2`,
        ].join('\n')
    await ui.setFields(ui.card('Créer un groupe d’effectif'), {
      sectionId: `${sectionKey === 'A' ? 'ATELIER-A' : 'ATELIER-B'} — ${sectionKey === 'A' ? 'Atelier A ATELIER' : 'Atelier B ATELIER'}`,
      code: key, windows, reason: `Effectif ${key} E2E`,
    })
    const pool = await ui.submit<{ poolId: string }>('Créer un groupe d’effectif')
    world.pools[key] = { id: pool.poolId, ownerSectionKey: sectionKey }
  }
  await createPool('P1', 'A')
  await openPlanning(adminPage, runtime, world.sections.A.id)
  const optionsResponse = await adminContext.request.get(`${runtime.baseURL}/api/v1/sections/${world.sections.A.id}/scenario-options`)
  const options = await optionsResponse.json() as { permissions: string[] }
  record('adminWithoutApply', { status: optionsResponse.status(), permissions: options.permissions })
  if (optionsResponse.status() !== 200 || options.permissions.includes('aps.apply') || options.permissions.includes('planning.move')) {
    throw new Error('les droits admin ne sont pas restreints comme attendu')
  }
  await adminPage.goto(`${runtime.baseURL}/administration`)
  world.schedulerAId = await auth.login(pageA, 'ordonnanceur-a-e2e@example.invalid')
  world.schedulerBId = await auth.login(pageB, 'ordonnanceur-b-e2e@example.invalid')
  return {
    runtime, world, profile, adminContext, adminPage, contextA, pageA, contextB, pageB,
    orderKeys: profile === 'ATELIER' ? ['OF-1', 'OF-2'] : ['OF-1', 'OF-MICRO-2'],
    secondSectionOrderKey: profile === 'ATELIER' ? 'OF-51' : 'OF-B-1',
    initialVersion: 0, errors, record,
  }
}
