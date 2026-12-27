// Virtualisation du Gantt : index par ressource puis fenêtre glissante, pour ne
// retenir que les segments visibles dans [debut, fin[. Logique pure, mesurable
// en Node sur 5 000 segments.

import type { Segment } from './types.ts'

export interface Fenetre {
  debut: number
  fin: number
}

export interface SegmentRendu {
  id: string
  operationId: string
  ressourceId: string
  x: number
  largeur: number
}

// Regroupe les segments par ressource, triés par début croissant.
export function indexerParRessource(segments: Segment[]): Map<string, Segment[]> {
  const index = new Map<string, Segment[]>()
  for (const s of segments) {
    const groupe = index.get(s.ressourceId)
    if (groupe) groupe.push(s)
    else index.set(s.ressourceId, [s])
  }
  for (const groupe of index.values()) groupe.sort((a, b) => a.debut - b.debut || a.id.localeCompare(b.id))
  return index
}

// Index du premier segment dont le début est strictement inférieur à `fin`,
// dans un groupe trié par début croissant (recherche binaire).
function borneSuperieure(groupe: Segment[], fin: number): number {
  let bas = 0
  let haut = groupe.length
  while (bas < haut) {
    const milieu = (bas + haut) >> 1
    if (groupe[milieu]!.debut < fin) bas = milieu + 1
    else haut = milieu
  }
  return bas
}

// Segments visibles d'une ressource dans la fenêtre, par balayage borné sur le
// groupe trié : coût O(log n + k), indépendant du nombre total de segments.
export function visiblesDans(groupeTrie: Segment[], fenetre: Fenetre): Segment[] {
  const borne = borneSuperieure(groupeTrie, fenetre.fin)
  const visibles: Segment[] = []
  for (let i = 0; i < borne; i++) {
    const s = groupeTrie[i]!
    if (s.fin > fenetre.debut) visibles.push(s)
  }
  return visibles
}

// Construit la liste de rendu (position x et largeur en pixels) des segments
// visibles dans la fenêtre, à l'échelle donnée.
export function decrireRendu(
  visibles: Segment[],
  fenetre: Fenetre,
  echellePxParSeconde: number,
): SegmentRendu[] {
  return visibles.map(s => ({
    id: s.id,
    operationId: s.operationId,
    ressourceId: s.ressourceId,
    x: (s.debut - fenetre.debut) * echellePxParSeconde,
    largeur: (s.fin - s.debut) * echellePxParSeconde,
  }))
}
