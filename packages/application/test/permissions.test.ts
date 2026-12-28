// SEC-01 : refus par défaut et portées site > section > ressource.

import { describe, expect, it } from 'vitest'

import { authorize, effectivePermissions, scopeCovers, type ScopeParents, type ScopeRef } from '../src/permissions.js'

const SITE: ScopeRef = { kind: 'site', refId: 'site-1' }
const SECTION: ScopeRef = { kind: 'section', refId: 'sec-1' }
const RESSOURCE: ScopeRef = { kind: 'resource', refId: 'res-1' }
const AUTRE_SECTION: ScopeRef = { kind: 'section', refId: 'sec-2' }

// Hiérarchie fictive : res-1 appartient à sec-1, sec-1 et sec-2 appartiennent à site-1.
const parents: ScopeParents = ref => {
  if (ref.kind === 'resource' && ref.refId === 'res-1') return SECTION
  if (ref.kind === 'section') return SITE
  return null
}

const rolePermissions = {
  lecteur: ['planning.read'],
  ordonnanceur: ['planning.read', 'planning.move', 'aps.simulate'],
  admin: ['planning.read', 'admin.users'],
}

describe('portées', () => {
  it('un site couvre ses sections et leurs ressources', () => {
    expect(scopeCovers(SITE, RESSOURCE, parents)).toBe(true)
    expect(scopeCovers(SITE, SECTION, parents)).toBe(true)
  })

  it('une section ne couvre pas une autre section', () => {
    expect(scopeCovers(SECTION, AUTRE_SECTION, parents)).toBe(false)
    expect(scopeCovers(SECTION, RESSOURCE, parents)).toBe(true)
  })

  it('une ressource ne couvre que elle-même', () => {
    expect(scopeCovers(RESSOURCE, SECTION, parents)).toBe(false)
    expect(scopeCovers(RESSOURCE, RESSOURCE, parents)).toBe(true)
  })

  it('seule une affectation globale explicite couvre toutes les portées locales', () => {
    const global = { kind: 'global', refId: '00000000-0000-0000-0000-000000000000' } as ScopeRef
    expect(scopeCovers(global, SECTION, parents)).toBe(true)
    expect(scopeCovers(global, RESSOURCE, parents)).toBe(true)
    expect(scopeCovers(SITE, global, parents)).toBe(false)
  })
})

describe('autorisation', () => {
  it('refuse par défaut sans affectation sur la portée', () => {
    const resultat = authorize({
      assignments: [{ roleCode: 'lecteur', scope: SECTION }],
      rolePermissions,
      requiredPermission: 'planning.read',
      askedScope: AUTRE_SECTION,
      parents,
    })
    expect(resultat).toEqual({ ok: false, reason: 'no-assignment' })
  })

  it('refuse une permission hors du rôle, même dans la portée', () => {
    const resultat = authorize({
      assignments: [{ roleCode: 'lecteur', scope: SITE }],
      rolePermissions,
      requiredPermission: 'aps.apply',
      askedScope: SECTION,
      parents,
    })
    expect(resultat).toEqual({ ok: false, reason: 'permission-denied' })
  })

  it('accepte via le rôle ayant la permission dans la portée', () => {
    const resultat = authorize({
      assignments: [
        { roleCode: 'lecteur', scope: SITE },
        { roleCode: 'ordonnanceur', scope: SECTION },
      ],
      rolePermissions,
      requiredPermission: 'planning.move',
      askedScope: RESSOURCE,
      parents,
    })
    expect(resultat).toEqual({ ok: true, viaRole: 'ordonnanceur' })
  })

  it('calcule les permissions effectives triées sur la portée demandée', () => {
    expect(
      effectivePermissions(
        [
          { roleCode: 'lecteur', scope: SITE },
          { roleCode: 'ordonnanceur', scope: SECTION },
        ],
        rolePermissions,
        RESSOURCE,
        parents,
      ),
    ).toEqual(['aps.simulate', 'planning.move', 'planning.read'])
  })
})
