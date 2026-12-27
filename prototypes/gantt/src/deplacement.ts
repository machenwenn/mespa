// Translation temporelle stricte (REQ-GANTT-003, cas GNT-01).
// Logique pure, sans navigateur : testable en Node, réutilisée par l'UI et par
// l'« API directe » du prototype. Aucune décision de faisabilité n'est prise
// ici côté client ; les règles sont rejouées identiquement quel que soit l'appelant.

import type {
  CodeRejet,
  CommandeDeplacement,
  EtatPlan,
  ResultatDeplacement,
} from './types.ts'

// Champs qu'un client n'a jamais le droit de transmettre dans une commande de
// déplacement : durée, ressource, quantité, efficience, découpage, etc.
const CHAMPS_INTERDITS = new Set([
  'duree',
  'fin',
  'ressourceId',
  'slotId',
  'quantite',
  'efficience',
  'decoupage',
  'segments',
])

function rejet(code: CodeRejet, detail: string): ResultatDeplacement {
  return { ok: false, code, detail }
}

// Deux intervalles [a, b[ et [c, d[ se chevauchent si a < d et c < b.
function chevauche(a: number, b: number, c: number, d: number): boolean {
  return a < d && c < b
}

export function detecterChampInterdit(commande: CommandeDeplacement): string | null {
  for (const champ of Object.keys(commande.champs ?? {})) {
    if (CHAMPS_INTERDITS.has(champ)) return champ
  }
  return null
}

// Déplace l'opération entière d'un delta uniforme : le serveur calcule
// delta = nouveauDebut - debut du premier segment, puis applique [a+δ, b+δ[
// à chaque segment. En cas de rejet, AUCUN segment n'est modifié.
export function deplacerOperation(
  etat: EtatPlan,
  commande: CommandeDeplacement,
): ResultatDeplacement {
  const champ = detecterChampInterdit(commande)
  if (champ !== null) {
    return rejet('CHAMP_INTERDIT', `Le champ « ${champ} » est interdit dans une commande de déplacement.`)
  }
  if (!Number.isInteger(commande.nouveauDebut)) {
    return rejet('DEBUT_INVALIDE', 'Le nouvel instant de début doit être un nombre entier de secondes.')
  }

  const concernes = etat.segments
    .filter(s => s.operationId === commande.operationId)
    .sort((a, b) => a.debut - b.debut)
  if (concernes.length === 0) {
    return rejet('OPERATION_INCONNUE', `Opération « ${commande.operationId} » sans segment. Impossible à déplacer.`)
  }

  const premier = concernes[0]!
  const delta = commande.nouveauDebut - premier.debut
  const proposes = concernes.map(s => ({ ...s, debut: s.debut + delta, fin: s.fin + delta }))

  if (proposes.some(s => s.fin <= s.debut)) {
    return rejet('DUREE_NON_POSITIVE', 'La translation produirait un segment de durée non positive.')
  }

  // Collision : un segment déplacé ne peut chevaucher aucun segment d'une
  // autre opération sur la même ressource. Rejet intégral de la commande.
  for (const p of proposes) {
    for (const autre of etat.segments) {
      if (autre.operationId === commande.operationId) continue
      if (autre.ressourceId !== p.ressourceId) continue
      if (chevauche(p.debut, p.fin, autre.debut, autre.fin)) {
        return rejet(
          'COLLISION',
          `Le segment [${p.debut}, ${p.fin}[ de l'opération « ${commande.operationId} » chevauche ` +
            `le segment [${autre.debut}, ${autre.fin}[ de l'opération « ${autre.operationId} » sur ${p.ressourceId}.`,
        )
      }
    }
  }

  // Fermeture : un segment déplacé sur une fermeture de la ressource est rejeté.
  for (const p of proposes) {
    for (const f of etat.fermetures) {
      if (f.ressourceId !== p.ressourceId) continue
      if (chevauche(p.debut, p.fin, f.debut, f.fin)) {
        return rejet(
          'FERMETURE',
          `Le segment [${p.debut}, ${p.fin}[ de l'opération « ${commande.operationId} » tombe sur la fermeture ` +
            `[${f.debut}, ${f.fin}[ de ${p.ressourceId}.`,
        )
      }
    }
  }

  const ids = new Set(concernes.map(s => s.id))
  const segments = [
    ...etat.segments.filter(s => !ids.has(s.id)),
    ...proposes,
  ].sort((a, b) => a.debut - b.debut || a.id.localeCompare(b.id))

  return { ok: true, delta, segments }
}
