// SEC-01 : journal en ajout seul (événement validé, port d'écriture) et registre minimal.

import { describe, expect, it } from 'vitest'

import { AUDIT_ACTIONS, createAuditEvent, type AuditPort } from '../src/audit.js'
import { activePermissions, checkCompatibility, type RegistryEntry } from '../src/registry.js'

describe('audit', () => {
  it('requiert action, entité, portée, corrélation et motif', () => {
    expect(() =>
      createAuditEvent({
        actorId: null,
        action: 'auth.login.refused',
        entity: 'user',
        scope: 'site:site-1',
        correlationId: '22222222-2222-4222-8222-222222222222',
        result: 'refused',
        motive: '',
      }),
    ).toThrow()
  })

  it('accepte un événement complet et impose une charge utile objet', () => {
    const event = createAuditEvent({
      actorId: '11111111-1111-4111-8111-111111111111',
      action: 'lock.added',
      entity: 'lock',
      entityId: '33333333-3333-4333-8333-333333333333',
      scope: 'section:sec-1',
      correlationId: '22222222-2222-4222-8222-222222222222',
      result: 'ok',
      motive: 'Verrou posé par l’ordonnanceur',
    })
    expect(event.payload).toEqual({})
    expect(AUDIT_ACTIONS).toContain('lock.added')
  })

  it('couvre les commandes d’administration, leurs refus et la récupération', () => {
    const commands = [
      'site.create', 'section.create', 'resource.create', 'resource.update', 'resource-group.create',
      'calendar.create', 'calendar.assign', 'calendar.exception', 'workforce.create',
      'routing.draft', 'routing.publish', 'work-order.create', 'work-order.release', 'work-order.progress',
      'user.create', 'user.role.grant', 'user.role.revoke', 'user.disable', 'user.mfa.reset',
    ]
    for (const command of commands) {
      expect(AUDIT_ACTIONS).toContain(command)
      expect(AUDIT_ACTIONS).toContain(`${command}.refused`)
    }
    expect(AUDIT_ACTIONS).toContain('auth.bootstrap')
    expect(AUDIT_ACTIONS).toContain('auth.logout')
    expect(AUDIT_ACTIONS).toContain('auth.recovery')
  })

  it('le port n’expose qu’un append : aucune mise à jour possible', async () => {
    const ecrits: unknown[] = []
    const port: AuditPort = { append: async e => void ecrits.push(e) }
    await port.append(createAuditEvent({
      actorId: null, action: 'auth.login', entity: 'session', scope: 'site:site-1',
      correlationId: '22222222-2222-4222-8222-222222222222', result: 'ok', motive: 'Connexion réussie',
    }))
    expect(ecrits).toHaveLength(1)
    expect(Object.keys(port)).toEqual(['append'])
  })
})

describe('registre des modules', () => {
  const registre: RegistryEntry[] = [
    { name: 'planning', version: '0.1.0', contractVersion: 1, enabled: true, permissions: ['planning.read'], updatedAt: '2027-01-11T08:00:00+01:00' },
    { name: 'aps', version: '0.1.0', contractVersion: 1, enabled: false, permissions: ['aps.simulate'], updatedAt: '2027-01-11T08:00:00+01:00' },
  ]

  it('accepte un module actif et compatible', () => {
    expect(checkCompatibility(registre, 'planning', 1)).toEqual({ ok: true })
  })

  it('refuse un module inconnu, incompatible ou désactivé', () => {
    expect(checkCompatibility(registre, 'inconnu', 1)).toEqual({ ok: false, reason: 'unknown-module' })
    expect(checkCompatibility(registre, 'planning', 2)).toEqual({ ok: false, reason: 'contract-mismatch' })
    expect(checkCompatibility(registre, 'aps', 1)).toEqual({ ok: false, reason: 'disabled' })
  })

  it('ne résout les permissions que des modules actifs', () => {
    expect(activePermissions(registre)).toEqual(['planning.read'])
  })
})
