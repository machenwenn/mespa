// Modèle minimal du prototype Gantt de MES-003.
// Tous les temps sont des secondes entières relatives à l'origine UTC du scénario.
// Bornes d'intervalle : [debut, fin[.

export interface Segment {
  id: string
  operationId: string
  ressourceId: string
  debut: number
  fin: number
  quantite: number
  efficience: number
}

export interface Fermeture {
  ressourceId: string
  debut: number
  fin: number
}

export interface EtatPlan {
  segments: Segment[]
  fermetures: Fermeture[]
}

// Commande de déplacement stricte : l'utilisateur ne choisit que le nouvel
// instant de début de l'opération entière. Tout autre champ est interdit.
export interface CommandeDeplacement {
  operationId: string
  nouveauDebut: number
  champs?: Record<string, unknown>
}

export type CodeRejet =
  | 'CHAMP_INTERDIT'
  | 'OPERATION_INCONNUE'
  | 'DEBUT_INVALIDE'
  | 'DUREE_NON_POSITIVE'
  | 'COLLISION'
  | 'FERMETURE'

export type ResultatDeplacement =
  | { ok: true; delta: number; segments: Segment[] }
  | { ok: false; code: CodeRejet; detail: string }
