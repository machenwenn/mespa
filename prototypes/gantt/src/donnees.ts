// Données synthétiques du prototype : une petite scène de démonstration à deux
// segments et un générateur déterministe pour la mesure à 5 000 segments.

import type { EtatPlan, Segment } from './types.ts'

const HEURE = 3600

// Scène de démonstration : OP-1 a deux segments (08 h–10 h et 11 h–12 h) sur
// la machine M1 ; OP-2 occupe 13 h–14 h sur M1 (collision si OP-1 avance de
// 2 h) ; M1 est fermée de 18 h à 20 h (rejet si un segment y est déplacé).
export function sceneDemo(): EtatPlan {
  return {
    segments: [
      { id: 'seg-1', operationId: 'OP-1', ressourceId: 'M1', debut: 8 * HEURE, fin: 10 * HEURE, quantite: 20, efficience: 1 },
      { id: 'seg-2', operationId: 'OP-1', ressourceId: 'M1', debut: 11 * HEURE, fin: 12 * HEURE, quantite: 20, efficience: 1 },
      { id: 'seg-3', operationId: 'OP-2', ressourceId: 'M1', debut: 13 * HEURE, fin: 14 * HEURE, quantite: 5, efficience: 1 },
    ],
    fermetures: [{ ressourceId: 'M1', debut: 18 * HEURE, fin: 20 * HEURE }],
  }
}

// Générateur déterministe (LCG) : n segments répartis sur `ressources`
// ressources sur un horizon de `horizonSecondes`, triés par début.
export function genererSegments(n: number, ressources: number, horizonSecondes: number, graine = 42): Segment[] {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('n doit être un entier positif')
  let etat = graine >>> 0
  const alea = () => {
    etat = (Math.imul(etat, 1664525) + 1013904223) >>> 0
    return etat / 0x100000000
  }
  const segments: Segment[] = []
  for (let i = 0; i < n; i++) {
    const ressourceId = `R${String(Math.floor(alea() * ressources)).padStart(3, '0')}`
    const duree = 600 + Math.floor(alea() * 7200)
    const debut = Math.floor(alea() * (horizonSecondes - duree))
    segments.push({
      id: `seg-${i}`,
      operationId: `OP-${Math.floor(i / 4)}`,
      ressourceId,
      debut,
      fin: debut + duree,
      quantite: 1 + Math.floor(alea() * 50),
      efficience: 1,
    })
  }
  return segments.sort((a, b) => a.debut - b.debut || a.id.localeCompare(b.id))
}
