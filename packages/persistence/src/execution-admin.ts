import type { AdminCommand } from '@mespa/contracts'
import type { Pool } from 'pg'

import {
  affecterCalendrierAdmin,
  ajouterExceptionCalendrierAdmin,
  creerCalendrierAdmin,
  creerEffectifAdmin,
  creerGroupeAlternativesAdmin,
  creerRessourceAdmin,
  creerSectionAdmin,
  creerSiteAdmin,
  modifierRessourceAdmin,
  partagerEffectifAdmin,
} from './administration.js'
import {
  creerOFAdmin,
  enregistrerBrouillonGammeAdmin,
  libererOFAdmin,
  publierGammeAdmin,
  saisirAvancementAdmin,
} from './atelier.js'
import type { CommandeAdminBase } from './commande-admin.js'
import {
  attribuerRoleAdmin,
  creerUtilisateurAdmin,
  desactiverUtilisateurAdmin,
  reinitialiserMfaAdmin,
  revoquerRoleAdmin,
} from './utilisateurs.js'

export async function executerAdministration(
  pool: Pool,
  base: CommandeAdminBase,
  command: AdminCommand,
): Promise<unknown> {
  switch (command.kind) {
    case 'site.create': return creerSiteAdmin(pool, base, command)
    case 'section.create': return creerSectionAdmin(pool, base, command)
    case 'resource.create': return creerRessourceAdmin(pool, base, command)
    case 'resource.update': return modifierRessourceAdmin(pool, base, command)
    case 'resource-group.create': return creerGroupeAlternativesAdmin(pool, base, command)
    case 'calendar.create': return creerCalendrierAdmin(pool, base, command)
    case 'calendar.assign': return affecterCalendrierAdmin(pool, base, command)
    case 'calendar.exception': return ajouterExceptionCalendrierAdmin(pool, base, command)
    case 'workforce.create': return creerEffectifAdmin(pool, base, command)
    case 'workforce.share': return partagerEffectifAdmin(pool, base, command)
    case 'routing.draft': return enregistrerBrouillonGammeAdmin(pool, base, command)
    case 'routing.publish': return publierGammeAdmin(pool, base, command)
    case 'work-order.create': return creerOFAdmin(pool, base, command)
    case 'work-order.release': return libererOFAdmin(pool, base, command)
    case 'work-order.progress': return saisirAvancementAdmin(pool, base, command)
    case 'user.create': return creerUtilisateurAdmin(pool, base, command)
    case 'user.role.grant': return attribuerRoleAdmin(pool, base, command)
    case 'user.role.revoke': return revoquerRoleAdmin(pool, base, command)
    case 'user.disable': return desactiverUtilisateurAdmin(pool, base, command)
    case 'user.mfa.reset': return reinitialiserMfaAdmin(pool, base, command)
  }
}
