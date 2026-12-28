// Ordre de fabrication : états, références externes et libération (REQ-OF-001 à 004, cas OF-01).
// UUID interne immuable ; référence externe indépendante avec source et numéro.

export const ETATS_OF = ['DRAFT', 'RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CLOSED', 'ARCHIVED', 'IMPORTED'] as const

export type EtatOF = (typeof ETATS_OF)[number]

const TRANSITIONS: Record<EtatOF, EtatOF[]> = {
  DRAFT: ['RELEASED', 'ARCHIVED'],
  IMPORTED: ['RELEASED', 'ARCHIVED'],
  RELEASED: ['IN_PROGRESS', 'ARCHIVED'],
  IN_PROGRESS: ['COMPLETED', 'ARCHIVED'],
  COMPLETED: ['CLOSED', 'ARCHIVED'],
  CLOSED: ['ARCHIVED'],
  ARCHIVED: [],
}

/** Transition autorisée du parcours manuel ; les transitions illégales sont refusées. */
export function transitionAutorisee(depuis: EtatOF, vers: EtatOF): boolean {
  return TRANSITIONS[depuis].includes(vers)
}

export interface ReferenceExterne {
  source: string
  number: string
  sequence?: string
  observedAtUtcMs: number
}

/** Identité de référence active : même source + site, doublon interdit même sans séquence. */
export function memeReferenceActive(a: ReferenceExterne, b: ReferenceExterne, siteId: string, siteA: string, siteB: string): boolean {
  return siteA === siteB && siteA === siteId && a.source === b.source && a.number === b.number && (a.sequence ?? '') === (b.sequence ?? '')
}

/** Un numéro peut être réutilisé après clôture sans renommer les archives (OF-01). */
export function reutilisationAutorisee(ancienne: { etat: EtatOF; siteId: string }, nouvelleSiteId: string): boolean {
  if (ancienne.siteId !== nouvelleSiteId) return true
  return ancienne.etat === 'CLOSED' || ancienne.etat === 'ARCHIVED'
}

export interface InstantaneLiberation {
  routingId: string
  gammeRevision: string
  gammeVersion: number
  quantite: number
  unite: string
  versionCalcul: string
}

/** La libération fige la révision ; un import rejeté ne laisse aucune référence partielle. */
export function liberer(brouillon: { etat: EtatOF; ref?: ReferenceExterne }, instantane: InstantaneLiberation): { ok: true; etat: 'RELEASED'; instantane: InstantaneLiberation } | { ok: false; reason: string } {
  if (brouillon.etat !== 'DRAFT' && brouillon.etat !== 'IMPORTED') {
    return { ok: false, reason: `transition interdite depuis ${brouillon.etat}` }
  }
  if (!instantane.routingId || !instantane.gammeRevision || !Number.isInteger(instantane.gammeVersion) || instantane.gammeVersion <= 0) {
    return { ok: false, reason: 'référence de gamme publiée incomplète' }
  }
  if (!Number.isFinite(instantane.quantite) || instantane.quantite <= 0 || !instantane.unite.trim()) {
    return { ok: false, reason: 'quantité et unité de libération invalides' }
  }
  return { ok: true, etat: 'RELEASED', instantane }
}

/** Refuse un cycle dans le graphe des opérations (prédécesseurs par index). */
export function grapheAcyclique(predecesseurs: Map<string, string | null>): boolean {
  const etat = new Map<string, 'gris' | 'noir'>()
  const visite = (op: string): boolean => {
    if (etat.get(op) === 'noir') return true
    if (etat.get(op) === 'gris') return false
    etat.set(op, 'gris')
    const pred = predecesseurs.get(op) ?? null
    if (pred && pred !== op && !visite(pred)) return false
    etat.set(op, 'noir')
    return true
  }
  for (const op of predecesseurs.keys()) if (!visite(op)) return false
  return true
}
