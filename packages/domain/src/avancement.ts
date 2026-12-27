// Avancement et sous-traitance simplifiée (REQ-PROG-001, cas PRO-01).
// Priorité au reste à faire validé, puis à la quantité restante avec phases réalisées déduites,
// sinon travail consommé sur plages ouvertes, pauses exclues.

import { travailConsommeSurPlages, type Window } from './calendrier.js'

export interface SaisieAvancement {
  quantiteConforme: number
  resteAFaireValide?: number
  horodatageUtcMs: number
  travailConsommeSecondes?: number
}

export interface ContexteAvancement {
  chargeTotaleSecondes: number
  quantiteCommande: number
  quantiteDejaRealisee: number
  phasesRealisees: string[]
  plagesOuvertes: Window[]
  debutTravailUtcMs: number
}

/** Reste à faire en secondes, marqué de son origine. */
export function resteAFaire(ctx: ContexteAvancement, saisie: SaisieAvancement): { secondes: number; origine: 'reste-valide' | 'quantite-restante' | 'travail-consomme' } {
  if (saisie.resteAFaireValide !== undefined && saisie.resteAFaireValide >= 0) {
    return { secondes: saisie.resteAFaireValide, origine: 'reste-valide' }
  }
  if (ctx.phasesRealisees.length > 0) {
    // Phases déjà réalisées déduites : on retranche la quantité correspondante.
    const restante = Math.max(0, ctx.quantiteCommande - ctx.quantiteDejaRealisee)
    const proportion = restante / ctx.quantiteCommande
    return { secondes: Math.ceil(ctx.chargeTotaleSecondes * proportion), origine: 'quantite-restante' }
  }
  const consomme = travailConsommeSurPlages(ctx.chargeTotaleSecondes, ctx.plagesOuvertes, ctx.debutTravailUtcMs, saisie.horodatageUtcMs)
  return { secondes: Math.max(0, ctx.chargeTotaleSecondes - consomme), origine: 'travail-consomme' }
}

/** Délai fixe de sous-traitance entre deux opérations, valeur initiale 3 600 s écoulées. */
export const DELAI_SOUS_TRAITANCE_SECONDES = 3600
