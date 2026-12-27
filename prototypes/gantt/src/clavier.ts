// Mapping clavier du prototype, pur et testable hors navigateur.
// La faisabilité du déplacement n'est JAMAIS décidée ici : les flèches ne
// produisent qu'une proposition de delta, appliquée ensuite par deplacerOperation.

export interface Touche {
  key: string
  shiftKey?: boolean
}

export type ActionClavier =
  | { type: 'deplacer'; deltaSecondes: number }
  | { type: 'appliquer' }
  | { type: 'annuler' }
  | { type: 'aucune' }

// Flèche gauche/droite : proposition de translation de ± quantum (1 h par
// défaut), ± 24 h avec Majuscule. Entrée : appliquer. Échap : annuler.
export function actionClavier(touche: Touche, quantumSecondes = 3600): ActionClavier {
  const multiplicateur = touche.shiftKey === true ? 24 : 1
  switch (touche.key) {
    case 'ArrowLeft':
      return { type: 'deplacer', deltaSecondes: -quantumSecondes * multiplicateur }
    case 'ArrowRight':
      return { type: 'deplacer', deltaSecondes: quantumSecondes * multiplicateur }
    case 'Enter':
      return { type: 'appliquer' }
    case 'Escape':
      return { type: 'annuler' }
    default:
      return { type: 'aucune' }
  }
}
