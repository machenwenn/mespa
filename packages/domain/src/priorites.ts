// Priorités configurables et explicables (REQ-APS-003, cas PRI-01).
// Ordre des rangs 1-2 protecteur (commencé, verrouillé) ; les rangs métier 3-6 sont
// réordonnables par profil de section. Départage final stable par identifiant (UUID).

import type { PlanOperation } from './plan.js'

export type Critere = 'started' | 'locked' | 'urgence' | 'risqueRetard' | 'echeance' | 'anciennete'

export const ORDRE_INITIAL: Critere[] = ['started', 'locked', 'urgence', 'risqueRetard', 'echeance', 'anciennete']

export interface ContextePriorite {
  /** Fin au plus tôt estimée de la chaîne restante, pour la marge (risque de retard). */
  finAuPlusTot: (op: PlanOperation) => number
  ordre: Critere[]
}

function valeur(op: PlanOperation, critere: Critere, ctx: ContextePriorite): number {
  switch (critere) {
    case 'started': return op.started ? 0 : 1
    case 'locked': return op.locked ? 0 : 1
    case 'urgence': return op.urgent ? 0 : 1
    case 'risqueRetard': {
      if (op.dueSeconds === undefined) return Number.POSITIVE_INFINITY // sans échéance, en dernier de sa classe
      return op.dueSeconds - ctx.finAuPlusTot(op) // marge restante, négative d'abord
    }
    case 'echeance': return op.dueSeconds ?? Number.POSITIVE_INFINITY
    case 'anciennete': return op.createdSeconds // OF le plus ancien en premier
  }
}

/** Comparateur de priorité ; ex æquo résolus par identifiant (départage stable UUID). */
export function comparerPriorite(a: PlanOperation, b: PlanOperation, ctx: ContextePriorite): number {
  for (const critere of ctx.ordre) {
    const va = valeur(a, critere, ctx)
    const vb = valeur(b, critere, ctx)
    if (va !== vb) return va - vb
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Valeurs affichables ayant départagé deux OF (REQ-APS-003). */
export function explicationDepartage(a: PlanOperation, b: PlanOperation, ctx: ContextePriorite): string[] {
  const lignes: string[] = []
  for (const critere of ctx.ordre) {
    const va = valeur(a, critere, ctx)
    const vb = valeur(b, critere, ctx)
    if (va !== vb) lignes.push(`${critere}: ${va} vs ${vb}`)
  }
  return lignes
}
