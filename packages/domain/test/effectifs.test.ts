// REQ-HUM-001 : trois machines, deux personnes, trois travaux d'une heure à 6 h.
// Deux départs à 6 h, le troisième à 7 h. Zéro disponible bloque, donnée absente = WORKFORCE_UNKNOWN.

import { describe, expect, it } from 'vitest'

import { verifierEffectif, type DemandeHumaine, type PlagePool } from '../src/effectifs.js'

const H = 3_600_000
const pool = 'equipe-a'
const plages: PlagePool[] = [{ poolId: pool, startUtcMs: 6 * H, endUtcMs: 18 * H, headcount: 2 }]

function demande(debutH: number, dureeH = 1): DemandeHumaine {
  return { poolId: pool, startUtcMs: debutH * H, endUtcMs: (debutH + dureeH) * H, count: 1 }
}

describe('HUM-01 · effectif agrégé', () => {
  it('deux réglages simultanés sont possibles avec deux personnes', () => {
    expect(verifierEffectif(pool, [demande(6), demande(6), demande(7)], plages)).toEqual({ ok: true })
  })

  it('trois besoins simultanés dépassent l’effectif de deux', () => {
    const r = verifierEffectif(pool, [demande(6), demande(6), demande(6)], plages)
    expect(r).toMatchObject({ ok: false, reason: 'WORKFORCE_CAPACITY', besoin: 3, dispo: 2 })
  })

  it('zéro disponible bloque une demande positive', () => {
    const r = verifierEffectif(pool, [demande(6)], [{ poolId: pool, startUtcMs: 6 * H, endUtcMs: 18 * H, headcount: 0 }])
    expect(r).toMatchObject({ ok: false, reason: 'WORKFORCE_CAPACITY', besoin: 1, dispo: 0 })
  })

  it('une donnée obligatoire manquante produit WORKFORCE_UNKNOWN', () => {
    const r = verifierEffectif(pool, [demande(6)], [])
    expect(r).toMatchObject({ ok: false, reason: 'WORKFORCE_UNKNOWN', besoin: 1 })
  })

  it('refuse les effectifs invalides et les plages chevauchantes', () => {
    expect(verifierEffectif(pool, [demande(6)], [{ poolId: pool, startUtcMs: 6 * H, endUtcMs: 18 * H, headcount: 1.5 }])).toMatchObject({
      ok: false,
      reason: 'WORKFORCE_UNKNOWN',
    })
    expect(verifierEffectif(pool, [demande(6)], [{ poolId: pool, startUtcMs: 6 * H, endUtcMs: 18 * H, headcount: -1 }])).toMatchObject({
      ok: false,
      reason: 'WORKFORCE_UNKNOWN',
    })
    expect(verifierEffectif(pool, [demande(6)], [
      { poolId: pool, startUtcMs: 6 * H, endUtcMs: 12 * H, headcount: 1 },
      { poolId: pool, startUtcMs: 11 * H, endUtcMs: 18 * H, headcount: 2 },
    ])).toMatchObject({ ok: false, reason: 'WORKFORCE_UNKNOWN' })
  })
})
