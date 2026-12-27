// Variantes de scénario (REQ-APS-006, cas OPT-03) : panne, urgence, heures
// supplémentaires. Chaque variante est indépendante, référence son parent et
// liste ses hypothèses ; aucun calcul ne modifie les engagements.

import type { CasSolveur, TravailCas } from './cas.js'

export interface Hypothese {
  kind: 'breakdown' | 'urgency' | 'overtime' | 'subcontracting' | 'other'
  label: string
  detail: string
}

/** Applique une hypothèse au cas, sans jamais modifier le cas parent. */
export function appliquerHypothese(cas: CasSolveur, hyp: Hypothese): CasSolveur {
  switch (hyp.kind) {
    case 'breakdown': {
      // Panne machine : une machine en moins sur l'horizon (variante de capacité).
      return { ...cas, machineCount: Math.max(1, cas.machineCount - 1), caseId: `${cas.caseId}+panne` }
    }
    case 'urgency': {
      // Urgence déclarée : poids décuplé et priorité maximale sur le premier travail.
      const jobs = cas.jobs.map<TravailCas>((j, i) => (i === 0 ? { ...j, weight: (j.weight ?? 1) * 10, priority: 0 } : j))
      return { ...cas, jobs, caseId: `${cas.caseId}+urgence` }
    }
    case 'overtime': {
      // Heures supplémentaires : horizon étendu de 2 h.
      return { ...cas, horizon: cas.horizon + 2 * 3600, caseId: `${cas.caseId}+hs` }
    }
    case 'subcontracting': {
      // Sous-traitance simplifiée : délai fixe ajouté après le premier travail (échéances décalées).
      const jobs = cas.jobs.map<TravailCas>(j => (j.due != null ? { ...j, due: j.due + 3600 } : j))
      return { ...cas, jobs, caseId: `${cas.caseId}+st` }
    }
    default:
      return { ...cas, caseId: `${cas.caseId}+${hyp.kind}` }
  }
}

/** Construit une variante complète : copie profonde + hypothèses appliquées dans l'ordre. */
export function variante(cas: CasSolveur, hypotheses: Hypothese[]): { cas: CasSolveur; hypotheses: Hypothese[] } {
  const copie: CasSolveur = JSON.parse(JSON.stringify(cas)) as CasSolveur
  let resultat = copie
  for (const hyp of hypotheses) resultat = appliquerHypothese(resultat, hyp)
  return { cas: resultat, hypotheses }
}
