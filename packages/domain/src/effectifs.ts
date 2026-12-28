// Effectifs agrégés par plage (REQ-HUM-001, ADR 0017) : aucune identité nominative.
// Pour chaque intervalle entre deux changements, la somme des besoins simultanés
// d'un groupe ne peut dépasser l'effectif disponible.

import type { Window } from './calendrier.js'

export interface PlagePool extends Window {
  poolId: string
  headcount: number
}

export interface DemandeHumaine extends Window {
  poolId: string
  count: number
}

/** Effectif d'un groupe à un instant donné. */
export function effectifPool(poolId: string, plages: PlagePool[], utcMs: number): number {
  let dispo = 0
  for (const p of plages) {
    if (p.poolId === poolId && p.startUtcMs <= utcMs && utcMs < p.endUtcMs) dispo = Math.max(dispo, p.headcount)
  }
  return dispo
}

/** Bornes d'analyse : tous les débuts et fins de demandes et de plages d'effectif. */
function bornes(poolId: string, demandes: DemandeHumaine[], plages: PlagePool[]): number[] {
  const points = new Set<number>()
  for (const d of demandes) if (d.poolId === poolId) {
    points.add(d.startUtcMs)
    points.add(d.endUtcMs)
  }
  for (const p of plages) if (p.poolId === poolId) {
    points.add(p.startUtcMs)
    points.add(p.endUtcMs)
  }
  return [...points].sort((a, b) => a - b)
}

export type ResultatEffectif =
  | { ok: true }
  | { ok: false; reason: 'WORKFORCE_CAPACITY' | 'WORKFORCE_UNKNOWN'; atUtcMs: number; besoin: number; dispo: number }

/** Vérifie, par intervalle entre changements, que les besoins cumulés d'un groupe tiennent. */
export function verifierEffectif(poolId: string, demandes: DemandeHumaine[], plages: PlagePool[]): ResultatEffectif {
  const invalide = (atUtcMs: number): ResultatEffectif => ({
    ok: false,
    reason: 'WORKFORCE_UNKNOWN',
    atUtcMs,
    besoin: demandes.filter(demande => demande.poolId === poolId).reduce((sum, demande) => sum + demande.count, 0),
    dispo: 0,
  })
  if (demandes.some(demande => demande.poolId === poolId && (!Number.isSafeInteger(demande.count) || demande.count < 0))) {
    return invalide(0)
  }
  const declarees = plages.filter(plage => plage.poolId === poolId).sort((a, b) => a.startUtcMs - b.startUtcMs)
  for (let index = 0; index < declarees.length; index += 1) {
    const plage = declarees[index]!
    if (!Number.isSafeInteger(plage.headcount) || plage.headcount < 0 || plage.endUtcMs <= plage.startUtcMs) return invalide(plage.startUtcMs)
    if (index > 0 && plage.startUtcMs < declarees[index - 1]!.endUtcMs) return invalide(plage.startUtcMs)
  }
  const points = bornes(poolId, demandes, plages)
  for (let i = 0; i + 1 < points.length; i++) {
    const debut = points[i]!
    const fin = points[i + 1]!
    const milieu = debut + (fin - debut) / 2
    let besoin = 0
    for (const d of demandes) {
      if (d.poolId === poolId && d.startUtcMs <= milieu && milieu < d.endUtcMs) besoin += d.count
    }
    if (besoin === 0) continue
    const dispo = effectifPool(poolId, plages, milieu)
    const declare = plages.some(p => p.poolId === poolId && p.startUtcMs <= milieu && milieu < p.endUtcMs)
    if (!declare) return { ok: false, reason: 'WORKFORCE_UNKNOWN', atUtcMs: milieu, besoin, dispo }
    if (besoin > dispo) return { ok: false, reason: 'WORKFORCE_CAPACITY', atUtcMs: milieu, besoin, dispo }
  }
  return { ok: true }
}
