import { totpAt } from '@mespa/application'
import type { EtapeGamme } from '@mespa/domain'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool } from 'pg'

import {
  affecterCalendrierAdmin,
  ajouterExceptionCalendrierAdmin,
  apercuJourAdmin,
  amorcerInstallation,
  authentifierLocal,
  controlerDroit,
  creerCalendrierAdmin,
  creerEffectifAdmin,
  creerGroupeAlternativesAdmin,
  creerOFAdmin,
  creerPool,
  creerRessourceAdmin,
  creerSiteAdmin,
  creerSectionAdmin,
  creerSessionAuth,
  creerUtilisateurAdmin,
  desactiverUtilisateurAdmin,
  enTransaction,
  enrolerMfa,
  enregistrerBrouillonGammeAdmin,
  installationAMorcer,
  libererOFAdmin,
  lireConsoleAdministration,
  lireDefinitionGamme,
  lireResourceAdministration,
  listerOFAdmin,
  listerUtilisateursAdmin,
  lireDetailOFAdmin,
  modifierRessourceAdmin,
  partagerEffectifAdmin,
  previsualiserLiberationOFAdmin,
  publierGammeAdmin,
  revoquerSessionAuth,
  saisirAvancementAdmin,
  validerSessionAuth,
  type CommandeAdminBase,
} from '../src/index.js'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)
const AT = new Date('2027-01-11T07:00:00Z')
const SESSION_SECRET = 'secret-de-test-mes-026-une-longueur-suffisante'

let pool: Pool
let adminId: string
let siteId: string
let mfaSecret: string
let emptyInitial = false

function base(acteurId = adminId, reason = 'Recette fictive ADM-02'): CommandeAdminBase {
  return { acteurId, correlationId: crypto.randomUUID(), cleIdempotence: crypto.randomUUID(), reason, at: AT }
}

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('TRUNCATE site CASCADE')
  await pool.query('TRUNCATE mespa_user CASCADE')
  emptyInitial = await installationAMorcer(pool)
  const bootstrap = await amorcerInstallation(pool, {
    email: 'admin@example.invalid',
    displayName: 'Administratrice fictive',
    password: 'mot-de-passe-FICTIF-026',
    siteCode: 'SITE-ADM-026',
    timezone: 'Europe/Paris',
    correlationId: crypto.randomUUID(),
    at: AT,
  })
  adminId = bootstrap.userId
  siteId = bootstrap.siteId
  mfaSecret = bootstrap.mfaSecret
})

afterAll(async () => {
  await pool?.end()
})

avecBase('ADM-02 · installation, authentification et administration', () => {
  it('amorce une seule fois, enrôle le MFA, révoque la session et protège le dernier administrateur', async () => {
    expect(emptyInitial).toBe(true)
    expect(await installationAMorcer(pool)).toBe(false)
    await expect(amorcerInstallation(pool, {
      email: 'autre@example.invalid',
      displayName: 'Second amorçage refusé',
      password: 'mot-de-passe-FICTIF-027',
      siteCode: 'SITE-AUTRE',
      timezone: 'Europe/Paris',
      correlationId: crypto.randomUUID(),
      at: AT,
    })).rejects.toMatchObject({ code: 'CONFLICT' })

    const pending = await authentifierLocal(pool, {
      email: 'admin@example.invalid',
      password: 'mot-de-passe-FICTIF-026',
      correlationId: crypto.randomUUID(),
      at: AT,
    })
    expect(pending).toMatchObject({ status: 'MFA_ENROLLMENT_REQUIRED', userId: adminId, mfaSecret })
    await enrolerMfa(pool, {
      userId: adminId,
      code: totpAt(mfaSecret, AT.getTime()),
      correlationId: crypto.randomUUID(),
      at: AT,
    })
    const authenticated = await authentifierLocal(pool, {
      email: 'admin@example.invalid',
      password: 'mot-de-passe-FICTIF-026',
      totpCode: totpAt(mfaSecret, AT.getTime()),
      correlationId: crypto.randomUUID(),
      at: AT,
    })
    expect(authenticated).toMatchObject({ status: 'AUTHENTICATED', user: { id: adminId, mfaEnabled: true } })

    const session = await creerSessionAuth(pool, {
      userId: adminId,
      secret: SESSION_SECRET,
      purpose: 'session',
      ttlSeconds: 3600,
      at: AT,
    })
    const validation = {
      token: session.token,
      userId: adminId,
      sessionId: session.sessionId,
      purpose: 'session' as const,
      at: new Date(AT.getTime() + 1000),
    }
    expect(await validerSessionAuth(pool, validation)).toBe(true)
    await revoquerSessionAuth(pool, { sessionId: session.sessionId, userId: adminId, correlationId: crypto.randomUUID(), at: AT })
    expect(await validerSessionAuth(pool, validation)).toBe(false)

    await expect(desactiverUtilisateurAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'user.disable',
      reason: 'Suppression accidentelle du dernier administrateur',
      userId: adminId,
      expectedVersion: 2,
      disabled: true,
    })).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('crée deux sections et deux slots, refuse doublons, hors portée et engagement par le seul rôle admin', async () => {
    const first = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Première section ADM-02', siteId, code: 'SECTION-A', name: 'Atelier A',
    })
    const second = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Seconde section ADM-02', siteId, code: 'SECTION-B', name: 'Atelier B',
    })
    const initialProfiles = await pool.query<{ section_id: string; version: number }>(
      'SELECT section_id, version FROM scheduling_profile WHERE section_id = ANY($1::uuid[]) ORDER BY section_id',
      [[first.sectionId, second.sectionId]],
    )
    expect(initialProfiles.rows).toEqual([
      { section_id: first.sectionId, version: 1 },
      { section_id: second.sectionId, version: 1 },
    ].sort((left, right) => left.section_id.localeCompare(right.section_id)))
    await expect(creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Doublon refusé', siteId, code: 'SECTION-A', name: 'Doublon',
    })).rejects.toMatchObject({ code: 'CONFLICT' })
    const resourceA = await creerRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: 'Machine à deux slots',
      sectionId: first.sectionId,
      code: 'M-A',
      resourceKind: 'machine',
      slots: [{ label: 'Slot A1' }, { label: 'Slot A2' }],
    })
    const resourceB = await creerRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: 'Machine de la seconde section',
      sectionId: second.sectionId,
      code: 'M-B',
      resourceKind: 'machine',
      slots: [{ label: 'Slot B1' }],
    })
    expect(resourceA.slotIds).toHaveLength(2)
    expect((await pool.query('SELECT count(*)::int AS n FROM resource_slot WHERE resource_id = $1', [resourceA.resourceId])).rows[0]!.n).toBe(2)

    const updated = await modifierRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.update',
      reason: 'Correction du code machine',
      resourceId: resourceA.resourceId,
      expectedVersion: 1,
      code: 'M-A-CORRIGE',
    })
    expect(updated.version).toBe(2)
    await expect(modifierRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.update',
      reason: 'Ancien onglet',
      resourceId: resourceA.resourceId,
      expectedVersion: 1,
      code: 'M-A-ANCIEN',
    })).rejects.toMatchObject({ code: 'VERSION_STALE' })
    expect((await pool.query('SELECT code FROM resource WHERE id = $1', [resourceA.resourceId])).rows[0]!.code).toBe('M-A-CORRIGE')

    await modifierRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.update',
      reason: 'Validité initialisée',
      resourceId: resourceA.resourceId,
      expectedVersion: 2,
      code: 'M-A-CORRIGE',
      validFrom: '2027-01-01T00:00:00Z',
      validTo: '2028-01-01T00:00:00Z',
    })
    await modifierRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.update',
      reason: 'Champs absents sans effacement',
      resourceId: resourceA.resourceId,
      expectedVersion: 3,
      code: 'M-A-SANS-EFFACEMENT',
    })
    const preservedValidity = await pool.query<{ valid_from: Date; valid_to: Date }>(
      'SELECT valid_from, valid_to FROM resource WHERE id = $1',
      [resourceA.resourceId],
    )
    expect(preservedValidity.rows[0]!.valid_from.toISOString()).toBe('2027-01-01T00:00:00.000Z')
    expect(preservedValidity.rows[0]!.valid_to.toISOString()).toBe('2028-01-01T00:00:00.000Z')
    await modifierRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.update',
      reason: 'Effacement explicite de la validité',
      resourceId: resourceA.resourceId,
      expectedVersion: 4,
      code: 'M-A-SANS-EFFACEMENT',
      validFrom: null,
      validTo: null,
    })
    const resourceAdmin = await creerUtilisateurAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'user.create',
      reason: 'Administrateur de la seule ressource A',
      email: 'admin-ressource@example.invalid',
      displayName: 'Admin ressource A',
      password: 'mot-de-passe-FICTIF-033',
      roleCode: 'admin',
      scope: { kind: 'resource', refId: resourceA.resourceId },
    })
    await modifierRessourceAdmin(pool, base(resourceAdmin.userId), {
      schemaVersion: 1,
      kind: 'resource.update',
      reason: 'Modification dans la portée ressource',
      resourceId: resourceA.resourceId,
      expectedVersion: 5,
      code: 'M-A-RESSOURCE',
    })
    await expect(modifierRessourceAdmin(pool, base(resourceAdmin.userId), {
      schemaVersion: 1,
      kind: 'resource.update',
      reason: 'Modification hors ressource',
      resourceId: resourceB.resourceId,
      expectedVersion: 1,
      code: 'M-B-INTERDIT-RESSOURCE',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const resourceConsole = await lireResourceAdministration(pool, { acteurId: resourceAdmin.userId, resourceId: resourceA.resourceId })
    expect(resourceConsole.resource.id).toBe(resourceA.resourceId)
    expect(resourceConsole.resource.slots.map(slot => slot.id).sort()).toEqual([...resourceA.slotIds].sort())
    expect(resourceConsole.audit.every(event => event.scope === `resource:${resourceA.resourceId}`)).toBe(true)
    await expect(lireResourceAdministration(pool, { acteurId: resourceAdmin.userId, resourceId: resourceB.resourceId })).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const limited = await creerUtilisateurAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'user.create',
      reason: 'Administrateur limité à la section A',
      email: 'admin-section@example.invalid',
      displayName: 'Admin section A',
      password: 'mot-de-passe-FICTIF-028',
      roleCode: 'admin',
      scope: { kind: 'section', refId: first.sectionId },
    })
    await expect(desactiverUtilisateurAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'user.disable',
      reason: 'Le dernier administrateur global reste protégé malgré un admin de section',
      userId: adminId,
      expectedVersion: 2,
      disabled: true,
    })).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(modifierRessourceAdmin(pool, base(limited.userId), {
      schemaVersion: 1,
      kind: 'resource.update',
      reason: 'Modification hors portée',
      resourceId: resourceB.resourceId,
      expectedVersion: 1,
      code: 'M-B-INTERDIT',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await pool.query('SELECT code FROM resource WHERE id = $1', [resourceB.resourceId])).rows[0]!.code).toBe('M-B')

    await expect(enTransaction(pool, client => controlerDroit(client, adminId, 'aps.apply', first.sectionId))).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const scheduler = await creerUtilisateurAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'user.create',
      reason: 'Ordonnanceur de la section A',
      email: 'ordonnanceur@example.invalid',
      displayName: 'Ordonnanceur A',
      password: 'mot-de-passe-FICTIF-029',
      roleCode: 'ordonnanceur',
      scope: { kind: 'section', refId: first.sectionId },
    })
    await expect(enTransaction(pool, client => controlerDroit(client, scheduler.userId, 'aps.apply', first.sectionId))).resolves.toBeUndefined()
    const supervisor = await creerUtilisateurAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'user.create',
      reason: 'Superviseur de la section A',
      email: 'superviseur@example.invalid',
      displayName: 'Superviseur A',
      password: 'mot-de-passe-FICTIF-030',
      roleCode: 'superviseur',
      scope: { kind: 'section', refId: first.sectionId },
    })
    const reader = await creerUtilisateurAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'user.create',
      reason: 'Lecteur de la section A',
      email: 'lecteur@example.invalid',
      displayName: 'Lecteur A',
      password: 'mot-de-passe-FICTIF-031',
      roleCode: 'lecteur',
      scope: { kind: 'section', refId: first.sectionId },
    })
    const users = await listerUtilisateursAdmin(pool, adminId)
    expect(users.find(user => user.userId === adminId)?.assignments[0]?.permissions).not.toContain('aps.apply')
    expect(users.find(user => user.userId === limited.userId)?.assignments[0]?.permissions).toContain('admin.organization.write')
    expect(users.find(user => user.userId === scheduler.userId)?.assignments[0]?.permissions).toContain('aps.apply')
    expect(users.find(user => user.userId === scheduler.userId)?.assignments[0]?.permissions).not.toContain('work-order.progress')
    expect(users.find(user => user.userId === supervisor.userId)?.assignments[0]?.permissions).toContain('work-order.progress')
    expect(users.find(user => user.userId === supervisor.userId)?.assignments[0]?.permissions).not.toContain('admin.organization.write')
    expect(users.find(user => user.userId === reader.userId)?.assignments[0]?.permissions).toContain('work-order.read')
    expect(users.find(user => user.userId === reader.userId)?.assignments[0]?.permissions).not.toContain('work-order.progress')
    await expect(enTransaction(pool, client => controlerDroit(client, reader.userId, 'work-order.progress', first.sectionId))).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(enTransaction(pool, client => controlerDroit(client, supervisor.userId, 'admin.organization.write', second.sectionId))).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const outsider = await creerUtilisateurAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'user.create',
      reason: 'Lecteur strictement limité à B',
      email: 'lecteur-b@example.invalid',
      displayName: 'Lecteur B',
      password: 'mot-de-passe-FICTIF-032',
      roleCode: 'lecteur',
      scope: { kind: 'section', refId: second.sectionId },
    })
    const filteredA = await listerUtilisateursAdmin(pool, adminId, first.sectionId)
    expect(filteredA.some(user => user.userId === outsider.userId)).toBe(false)
    expect(filteredA.some(user => user.userId === adminId)).toBe(false)
    expect(filteredA.flatMap(user => user.assignments).every(assignment => assignment.scope.kind !== 'global' && assignment.scope.refId !== second.sectionId)).toBe(true)
    const filteredSite = await listerUtilisateursAdmin(pool, adminId, undefined, siteId)
    expect(filteredSite.some(user => user.userId === outsider.userId)).toBe(true)
    expect(filteredSite.some(user => user.userId === adminId)).toBe(false)
    expect(filteredSite.flatMap(user => user.assignments).every(assignment => assignment.scope.kind !== 'global')).toBe(true)
    await expect(listerUtilisateursAdmin(pool, limited.userId)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(listerUtilisateursAdmin(pool, limited.userId, second.sectionId)).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const otherCalendar = await creerCalendrierAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'calendar.create',
      reason: 'Calendrier confidentiel de B',
      siteId,
      label: 'CALENDRIER-B-SECRET',
      cycles: [{ label: 'Jour B', shifts: [{ daysOfWeek: [1], startLocal: '08:00', endLocal: '10:00' }] }],
      exceptions: [],
    })
    await affecterCalendrierAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'calendar.assign',
      reason: 'Affectation confidentielle de B',
      calendarId: otherCalendar.calendarId,
      cycleId: otherCalendar.cycleIds[0]!,
      resourceId: resourceB.resourceId,
      fromAt: '2027-01-11T00:00:00Z',
      toAt: '2027-01-12T00:00:00Z',
    })
    const draftB = await enregistrerBrouillonGammeAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'routing.draft',
      reason: 'Article confidentiel de B',
      siteId,
      articleCode: 'ARTICLE-B-SECRET',
      unit: 'piece',
      revisionCode: 'REV-B-SECRET',
      revisionVersion: 1,
      routingCode: 'GAM-B-SECRET',
      routingVersion: 1,
      steps: [{
        code: 'OP-B-SECRET',
        position: 1,
        quantityReference: 1,
        quantityUnit: 'piece',
        rawTimeSeconds: 60,
        rawTimeUnit: 'second',
        setupSeconds: 0,
        startupSeconds: 0,
        efficiencyRatio: 1,
        efficiencyUnit: 'ratio',
        interruptible: false,
        pauseRule: 'AUCUNE',
        slotIds: resourceB.slotIds,
        workforce: [],
        predecessors: [],
      }],
    })
    await publierGammeAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'routing.publish',
      reason: 'Publication confidentielle de B',
      routingId: draftB.routingId,
      expectedVersion: draftB.lockVersion,
    })
    const consoleA = await lireConsoleAdministration(pool, { acteurId: limited.userId, sectionId: first.sectionId })
    expect(consoleA.sections.map(section => section.id)).toEqual([first.sectionId])
    expect(consoleA.resources.some(resource => resource.id === resourceB.resourceId)).toBe(false)
    expect(consoleA.calendars.some(calendar => calendar.id === otherCalendar.calendarId)).toBe(false)
    expect(consoleA.calendars.flatMap(calendar => calendar.assignments).every(assignment => assignment.resourceId !== resourceB.resourceId)).toBe(true)
    expect(consoleA.revisions.some(revision => revision.articleCode === 'ARTICLE-B-SECRET')).toBe(false)
    expect(consoleA.users.some(user => user.userId === adminId || user.userId === outsider.userId)).toBe(false)
    expect(consoleA.audit.every(event => event.scope !== `section:${second.sectionId}` && event.scope !== `site:${siteId}` && event.scope !== 'global:local')).toBe(true)
  })

  it('partage un effectif entre sections avec audit, idempotence et refus hors site', async () => {
    const owner = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Section propriétaire du partage', siteId, code: 'SECTION-PARTAGE-A', name: 'Partage A',
    })
    const guest = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Section invitée du partage', siteId, code: 'SECTION-PARTAGE-B', name: 'Partage B',
    })
    const workforce = await creerEffectifAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'workforce.create',
      reason: 'Effectif partagé ATELIER',
      sectionId: owner.sectionId,
      code: 'EQUIPE-PARTAGE',
      windows: [{ startAt: '2027-01-11T00:00:00Z', endAt: '2027-01-12T00:00:00Z', headcount: 2 }],
    })
    const command = {
      schemaVersion: 1 as const,
      kind: 'workforce.share' as const,
      reason: 'Partage contrôlé entre deux sections',
      poolId: workforce.poolId,
      sectionId: guest.sectionId,
    }
    const basePartage = base()
    const shared = await partagerEffectifAdmin(pool, basePartage, command)
    expect(shared).toMatchObject({ poolId: workforce.poolId, sectionId: guest.sectionId, rejoue: false })
    const replayed = await partagerEffectifAdmin(pool, basePartage, command)
    expect(replayed).toMatchObject({ poolId: workforce.poolId, sectionId: guest.sectionId, rejoue: true })
    expect((await pool.query('SELECT count(*)::int AS n FROM workforce_pool_section WHERE pool_id = $1 AND section_id = $2', [workforce.poolId, guest.sectionId])).rows[0]!.n).toBe(1)
    const otherSite = await creerSiteAdmin(pool, base(), {
      schemaVersion: 1, kind: 'site.create', reason: 'Site étranger au partage', code: 'SITE-PARTAGE-ETRANGER', timezone: 'Europe/Paris',
    })
    const otherSection = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Section étrangère au partage', siteId: otherSite.siteId, code: 'SECTION-ETRANGERE', name: 'Étrangère',
    })
    await expect(partagerEffectifAdmin(pool, base(), { ...command, sectionId: otherSection.sectionId })).rejects.toMatchObject({ code: 'INVALID_CONTENT' })
  })

  it('accepte une seule écriture sur la version initiale entre deux onglets', async () => {
    const section = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Section concurrence', siteId, code: 'SECTION-CONCURRENCE', name: 'Concurrence',
    })
    const resource = await creerRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: 'Machine concurrente',
      sectionId: section.sectionId,
      code: 'M-CONCURRENCE',
      resourceKind: 'machine',
      slots: [{ label: 'Slot unique' }],
    })
    const command = (code: string) => ({
      schemaVersion: 1 as const,
      kind: 'resource.update' as const,
      reason: `Onglet ${code}`,
      resourceId: resource.resourceId,
      expectedVersion: 1,
      code,
    })
    const results = await Promise.allSettled([
      modifierRessourceAdmin(pool, base(), command('M-ONGLET-1')),
      modifierRessourceAdmin(pool, base(), command('M-ONGLET-2')),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult
    expect(rejected.reason).toMatchObject({ code: 'VERSION_STALE' })
    expect(['M-ONGLET-1', 'M-ONGLET-2']).toContain((await pool.query('SELECT code FROM resource WHERE id = $1', [resource.resourceId])).rows[0]!.code)
  })

  it('aperçoit la nuit et son exception avec ouvert, fermé, zéro et inconnu', async () => {
    const section = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Section horaires', siteId, code: 'SECTION-NUIT', name: 'Atelier de nuit',
    })
    const resource = await creerRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: 'Machine de nuit à deux slots',
      sectionId: section.sectionId,
      code: 'M-NUIT',
      resourceKind: 'machine',
      slots: [{ label: 'Nuit 1' }, { label: 'Nuit 2' }],
    })
    const workforce = await creerEffectifAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'workforce.create',
      reason: 'Effectifs de nuit variables',
      sectionId: section.sectionId,
      code: 'EQUIPE-NUIT',
      windows: [
        { startAt: '2027-01-11T21:00:00Z', endAt: '2027-01-11T23:00:00Z', headcount: 2 },
        { startAt: '2027-01-11T23:00:00Z', endAt: '2027-01-12T01:00:00Z', headcount: 2 },
        { startAt: '2027-01-12T01:00:00Z', endAt: '2027-01-12T02:00:00Z', headcount: 2 },
        { startAt: '2027-01-12T02:00:00Z', endAt: '2027-01-12T05:00:00Z', headcount: 0 },
      ],
    })
    const calendar = await creerCalendrierAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'calendar.create',
      reason: 'Cycle de nuit 22 h–6 h',
      siteId,
      label: 'Calendrier nuit ADM-02',
      cycles: [{ label: 'Nuit', shifts: [{ daysOfWeek: [1, 2, 3, 4, 5, 6, 7], startLocal: '22:00', endLocal: '06:00' }] }],
      exceptions: [],
    })
    const assignment = {
      schemaVersion: 1 as const,
      reason: 'Affectation datée de nuit',
      calendarId: calendar.calendarId,
      cycleId: calendar.cycleIds[0]!,
      fromAt: '2027-01-11T00:00:00+01:00',
      toAt: '2027-01-13T00:00:00+01:00',
    }
    await affecterCalendrierAdmin(pool, base(), { ...assignment, kind: 'calendar.assign', resourceId: resource.resourceId })
    await affecterCalendrierAdmin(pool, base(), { ...assignment, kind: 'calendar.assign', poolId: workforce.poolId })
    await ajouterExceptionCalendrierAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'calendar.exception',
      reason: 'Exception fictive de nuit',
      calendarId: calendar.calendarId,
      exception: {
        kind: 'closure',
        startAt: '2027-01-12T00:00:00+01:00',
        endAt: '2027-01-12T02:00:00+01:00',
        label: 'Fermeture exceptionnelle',
      },
    })
    const preview = await apercuJourAdmin(pool, {
      acteurId: adminId,
      sectionId: section.sectionId,
      resourceId: resource.resourceId,
      poolId: workforce.poolId,
      date: '2027-01-12',
    })
    expect(preview.slots).toHaveLength(2)
    const intervals = preview.slots[0]!.intervals
    expect(new Set(intervals.map(interval => interval.status))).toEqual(new Set(['OUVERT', 'FERME', 'ZERO', 'INCONNU']))
    expect(intervals).toContainEqual({
      startAt: '2027-01-12T01:00:00.000Z',
      endAt: '2027-01-12T02:00:00.000Z',
      status: 'OUVERT',
      headcount: 2,
    })
    expect(intervals).toContainEqual({
      startAt: '2027-01-12T02:00:00.000Z',
      endAt: '2027-01-12T05:00:00.000Z',
      status: 'ZERO',
      headcount: 0,
    })
  })

  it('publie GAM-02, libère deux OF, fige la révision et persiste les corrections', async () => {
    const section = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Section GAM-02', siteId, code: 'SECTION-GAM-02', name: 'Atelier GAM-02',
    })
    const resource = await creerRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: 'Machine GAM-02',
      sectionId: section.sectionId,
      code: 'M-GAM-02',
      resourceKind: 'machine',
      slots: [{ label: 'GAM 1' }, { label: 'GAM 2' }],
    })
    const workforce = await creerEffectifAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'workforce.create',
      reason: 'Groupe GAM-02',
      sectionId: section.sectionId,
      code: 'EQUIPE-GAM-02',
      windows: [{ startAt: '2027-01-11T00:00:00Z', endAt: '2027-01-13T00:00:00Z', headcount: 2 }],
    })
    const [slotA, slotB] = resource.slotIds
    const steps: EtapeGamme[] = [
      { code: 'OP-10', position: 1, rawTimeSeconds: 7_200, predecessors: [], slotIds: [slotA!], workforce: [{ poolId: workforce.poolId, setup: 1, startup: 1, run: 0 }] },
      { code: 'OP-20', position: 2, rawTimeSeconds: 18_000, predecessors: [{ code: 'OP-10', delaySeconds: 0, delayUnit: 'second' }], slotIds: [slotA!, slotB!], workforce: [] },
      { code: 'OP-30', position: 3, rawTimeSeconds: 3_600, predecessors: [{ code: 'OP-20', delaySeconds: 0, delayUnit: 'second' }], slotIds: [slotA!], workforce: [] },
      { code: 'OP-40', position: 4, rawTimeSeconds: 10_800, predecessors: [{ code: 'OP-30', delaySeconds: 0, delayUnit: 'second' }], slotIds: [slotA!], workforce: [] },
    ].map(step => ({
      quantityReference: 1,
      quantityUnit: 'piece',
      rawTimeUnit: 'second',
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: false,
      pauseRule: 'AUCUNE',
      ...step,
    }))
    const draftCommand = {
      schemaVersion: 1 as const,
      kind: 'routing.draft' as const,
      reason: 'Brouillon GAM-02',
      siteId,
      articleCode: 'ART-GAM-02',
      unit: 'piece',
      revisionCode: 'REV-1',
      revisionVersion: 1,
      routingCode: 'GAM-02',
      routingVersion: 1,
      steps,
    }
    const draft = await enregistrerBrouillonGammeAdmin(pool, base(), draftCommand)
    expect(draft.status).toBe('DRAFT')
    await expect(enregistrerBrouillonGammeAdmin(pool, base(), {
      ...draftCommand,
      reason: 'Cycle fautif',
      articleCode: 'ART-CYCLE',
      steps: [
        { ...steps[0]!, code: 'A', predecessors: [{ code: 'B', delaySeconds: 0, delayUnit: 'second' }] },
        { ...steps[1]!, code: 'B', predecessors: [{ code: 'A', delaySeconds: 0, delayUnit: 'second' }] },
      ],
    })).rejects.toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: 'CYCLE_DETECTED', detail: expect.stringMatching(/A → B → A|B → A → B/) }),
      ]),
    })
    const published = await publierGammeAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'routing.publish',
      reason: 'Publication immuable GAM-02',
      routingId: draft.routingId,
      expectedVersion: draft.lockVersion,
    })
    expect(published.status).toBe('PUBLISHED')
    await expect(pool.query('UPDATE routing_step SET raw_time_seconds = 1 WHERE routing_id = $1', [draft.routingId])).rejects.toThrow(/immuable/)

    const createOrder = (number: string) => ({
      schemaVersion: 1 as const,
      kind: 'work-order.create' as const,
      reason: `Création ${number}`,
      sectionId: section.sectionId,
      articleRevisionId: published.articleRevisionId,
      quantity: 1,
      unit: 'piece',
      dueAt: '2027-01-12T00:00:00Z',
      externalRef: { source: 'ERP-FICTIF', number },
      urgency: number.endsWith('1') ? { motive: 'Urgence fictive motivée', weight: 2 } : undefined,
    })
    const firstOrder = await creerOFAdmin(pool, base(), createOrder('OF-ADM-001'))
    const secondOrder = await creerOFAdmin(pool, base(), createOrder('OF-ADM-002'))
    expect((await previsualiserLiberationOFAdmin(pool, { acteurId: adminId, workOrderId: firstOrder.workOrderId })).totalSeconds).toBe(39_600)
    const releaseBase = base()
    const releaseCommand = {
      schemaVersion: 1 as const,
      kind: 'work-order.release' as const,
      reason: 'Libération confirmée GAM-02',
      workOrderId: firstOrder.workOrderId,
      expectedVersion: 1,
      confirmation: true as const,
    }
    const firstRelease = await libererOFAdmin(pool, releaseBase, releaseCommand)
    expect(firstRelease.operationIds).toHaveLength(4)
    expect(firstRelease.totalSeconds).toBe(39_600)
    const replay = await libererOFAdmin(pool, releaseBase, releaseCommand)
    expect(replay).toMatchObject({ rejoue: true, operationIds: firstRelease.operationIds })
    await libererOFAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'work-order.release',
      reason: 'Seconde libération GAM-02',
      workOrderId: secondOrder.workOrderId,
      expectedVersion: 1,
      confirmation: true,
    })

    const secondDraft = await enregistrerBrouillonGammeAdmin(pool, base(), {
      ...draftCommand,
      reason: 'Révision maître ultérieure',
      revisionCode: 'REV-2',
      revisionVersion: 2,
      routingVersion: 2,
      steps: [{ ...steps[0]!, rawTimeSeconds: 9_000 }, ...steps.slice(1)],
    })
    await publierGammeAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'routing.publish',
      reason: 'Publication REV-2',
      routingId: secondDraft.routingId,
      expectedVersion: secondDraft.lockVersion,
    })
    const frozen = await pool.query<{ total: number }>(
      'SELECT sum(duration_seconds)::int AS total FROM work_order_operation WHERE work_order_id = $1',
      [firstOrder.workOrderId],
    )
    expect(frozen.rows[0]!.total).toBe(39_600)

    const operationId = firstRelease.operationIds[0]!
    const progress = await saisirAvancementAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'work-order.progress',
      reason: 'Première saisie d’avancement',
      operationId,
      expectedVersion: 1,
      quantityConforme: 0.25,
      at: '2027-01-11T08:00:00Z',
      completedPhases: [],
    })
    expect(progress).toMatchObject({ remainingSeconds: 5_400, origin: 'quantite-restante', version: 2 })
    const correction = await saisirAvancementAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'work-order.progress',
      reason: 'Correction auditée du reste',
      operationId,
      expectedVersion: 2,
      quantityConforme: 0.25,
      resteAFaire: 900,
      at: '2027-01-11T09:00:00Z',
      completedPhases: [],
    })
    expect(correction).toMatchObject({ remainingSeconds: 900, origin: 'reste-valide', version: 3 })
    const detail = await lireDetailOFAdmin(pool, { acteurId: adminId, workOrderId: firstOrder.workOrderId })
    expect(detail.operations[0]).toMatchObject({
      remainingSeconds: 900,
      lastProgress: { validatedRemainingSeconds: 900, computedRemainingSeconds: 900, origin: 'reste-valide' },
    })
    expect((await pool.query('SELECT count(*)::int AS n FROM work_order_progress WHERE operation_id = $1', [operationId])).rows[0]!.n).toBe(2)

    const firstPage = await listerOFAdmin(pool, { acteurId: adminId, sectionId: section.sectionId, limit: 1 })
    expect(firstPage.total).toBe(2)
    expect(firstPage.items).toHaveLength(1)
    expect(firstPage.nextCursor).toBeTruthy()
    const secondPage = await listerOFAdmin(pool, { acteurId: adminId, sectionId: section.sectionId, limit: 1, cursor: firstPage.nextCursor! })
    expect(secondPage.items[0]!.workOrderId).not.toBe(firstPage.items[0]!.workOrderId)
    const search = await listerOFAdmin(pool, { acteurId: adminId, sectionId: section.sectionId, search: 'OF-ADM-001' })
    expect(search.total).toBe(1)
    expect(search.items[0]!.workOrderId).toBe(firstOrder.workOrderId)
  })

  it('résout les groupes dans le site puis fige leurs slots sans suivre les changements ultérieurs', async () => {
    const section = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Section groupes', siteId, code: 'SECTION-GROUPES', name: 'Groupes',
    })
    const resource = await creerRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: 'Machine à alternatives',
      sectionId: section.sectionId,
      code: 'M-GROUPES',
      resourceKind: 'machine',
      slots: [{ label: 'Alternative 1' }, { label: 'Alternative 2' }],
    })
    const group = await creerGroupeAlternativesAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource-group.create',
      reason: 'Groupe de deux alternatives',
      sectionId: section.sectionId,
      code: 'GROUPE-A',
      slotIds: resource.slotIds,
    })
    const draftCommand = {
      schemaVersion: 1 as const,
      kind: 'routing.draft' as const,
      reason: 'Brouillon porté par un groupe',
      siteId,
      articleCode: 'ART-GROUPE',
      unit: 'piece',
      revisionCode: 'REV-GROUPE-1',
      revisionVersion: 1,
      routingCode: 'GAM-GROUPE',
      routingVersion: 1,
      steps: [{
        code: 'OP-GROUPE',
        position: 1,
        quantityReference: 1,
        quantityUnit: 'piece',
        rawTimeSeconds: 60,
        rawTimeUnit: 'second' as const,
        setupSeconds: 0,
        startupSeconds: 0,
        efficiencyRatio: 1,
        efficiencyUnit: 'ratio' as const,
        interruptible: false,
        pauseRule: 'AUCUNE' as const,
        slotIds: [],
        groupIds: [group.groupId],
        workforce: [],
        predecessors: [],
      }],
    }
    const draft = await enregistrerBrouillonGammeAdmin(pool, base(), draftCommand)
    expect((await pool.query('SELECT count(*)::int AS n FROM routing_step_group rsg JOIN routing_step rs ON rs.id = rsg.step_id WHERE rs.routing_id = $1', [draft.routingId])).rows[0]!.n).toBe(1)
    expect((await pool.query('SELECT count(*)::int AS n FROM routing_step_slot rss JOIN routing_step rs ON rs.id = rss.step_id WHERE rs.routing_id = $1', [draft.routingId])).rows[0]!.n).toBe(0)
    await publierGammeAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'routing.publish',
      reason: 'Publication avec expansion du groupe',
      routingId: draft.routingId,
      expectedVersion: draft.lockVersion,
    })
    const read = () => enTransaction(pool, client => lireDefinitionGamme(client, draft.routingId))
    expect((await read()).steps[0]!.slotIds.sort()).toEqual([...resource.slotIds].sort())
    await pool.query('DELETE FROM resource_group_slot WHERE group_id = $1 AND slot_id = $2', [group.groupId, resource.slotIds[0]])
    expect((await read()).steps[0]!.slotIds.sort()).toEqual([...resource.slotIds].sort())
    const step = await pool.query<{ id: string }>('SELECT id FROM routing_step WHERE routing_id = $1', [draft.routingId])
    await expect(pool.query('INSERT INTO routing_step_group (step_id, group_id) VALUES ($1, $2)', [step.rows[0]!.id, group.groupId])).rejects.toThrow(/immuable/)

    const otherSite = await creerSiteAdmin(pool, base(), {
      schemaVersion: 1, kind: 'site.create', reason: 'Site étranger au groupe', code: 'SITE-GROUPE-B', timezone: 'Europe/Paris',
    })
    const otherSection = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Section étrangère', siteId: otherSite.siteId, code: 'SECTION-GROUPE-B', name: 'Étrangère',
    })
    const otherResource = await creerRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: 'Slot étranger',
      sectionId: otherSection.sectionId,
      code: 'M-GROUPE-B',
      resourceKind: 'machine',
      slots: [{ label: 'Slot étranger' }],
    })
    const otherGroup = await creerGroupeAlternativesAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource-group.create',
      reason: 'Groupe étranger',
      sectionId: otherSection.sectionId,
      code: 'GROUPE-B',
      slotIds: otherResource.slotIds,
    })
    await expect(enregistrerBrouillonGammeAdmin(pool, base(), {
      ...draftCommand,
      reason: 'Référence inter-sites refusée',
      articleCode: 'ART-GROUPE-INTERDIT',
      revisionCode: 'REV-GROUPE-INTERDIT',
      steps: [{ ...draftCommand.steps[0]!, groupIds: [otherGroup.groupId] }],
    })).rejects.toThrow(/étranger/)
    await expect(pool.query('INSERT INTO resource_group_slot (group_id, slot_id) VALUES ($1, $2)', [group.groupId, otherResource.slotIds[0]])).rejects.toThrow(/étranger/)
  })

  it('invalide les simulations et leurs jobs lors d’un changement de référentiel', async () => {
    const section = await creerSectionAdmin(pool, base(), {
      schemaVersion: 1, kind: 'section.create', reason: 'Section obsolescence', siteId, code: 'SECTION-STALE', name: 'Obsolescence',
    })
    const resource = await creerRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: 'Machine à modifier',
      sectionId: section.sectionId,
      code: 'M-STALE',
      resourceKind: 'machine',
      slots: [{ label: 'Slot stale' }],
    })
    const input = await pool.query<{ id: string }>(
      "INSERT INTO simulation_input (fingerprint, payload) VALUES ($1, '{}'::jsonb) RETURNING id",
      [crypto.randomUUID()],
    )
    const simulation = await pool.query<{ id: string }>(
      'INSERT INTO simulation (section_id, author_id, input_id) VALUES ($1, $2, $3) RETURNING id',
      [section.sectionId, adminId, input.rows[0]!.id],
    )
    const simulationId = simulation.rows[0]!.id
    await pool.query('INSERT INTO job (simulation_id) VALUES ($1)', [simulationId])
    const result = await modifierRessourceAdmin(pool, base(), {
      schemaVersion: 1,
      kind: 'resource.update',
      reason: 'Changement qui invalide la photographie',
      resourceId: resource.resourceId,
      expectedVersion: 1,
      code: 'M-STALE-NOUVEAU',
    })
    expect(result.simulationsInvalidees).toBe(1)
    expect((await pool.query('SELECT cycle FROM simulation WHERE id = $1', [simulationId])).rows[0]!.cycle).toBe('STALE')
    expect((await pool.query('SELECT state FROM job WHERE simulation_id = $1', [simulationId])).rows[0]!.state).toBe('CANCELLED')
    expect((await pool.query("SELECT count(*)::int AS n FROM outbox_message WHERE section_id = $1 AND event_type = 'simulation.stale'", [section.sectionId])).rows[0]!.n).toBe(1)
  })
})
