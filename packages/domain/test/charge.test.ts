// CHG-01 : tableau de calcul de charge de docs/specs/metier.md, refus des entrées invalides.

import { describe, expect, it } from 'vitest'

import { calculerCharge, ratioDepuisPourcentage } from '../src/charge.js'

const base = { quantity: 20, quantityReference: 10, rawTimeSeconds: 3600, setupSeconds: 1800, startupSeconds: 0 }

describe('CHG-01 · calcul de charge', () => {
  it('rejoue le tableau de la spécification', () => {
    expect(calculerCharge({ ...base, efficiencyRatio: 0.8 })).toBe(10800)
    expect(calculerCharge({ ...base, efficiencyRatio: 1.0 })).toBe(9000)
    expect(calculerCharge({ ...base, efficiencyRatio: 1.1 })).toBe(8346) // arrondi supérieur une seule fois
    expect(calculerCharge({ ...base, efficiencyRatio: 3.0 })).toBe(4200)
    expect(calculerCharge({ quantity: 5, quantityReference: 10, rawTimeSeconds: 3600, setupSeconds: 600, startupSeconds: 120, efficiencyRatio: 1.0 })).toBe(2520)
  })

  it('refuse ratio nul, négatif, absent ou non fini, et quantité de référence non positive', () => {
    expect(calculerCharge({ ...base, efficiencyRatio: 0 })).toBe('efficiency-not-positive')
    expect(calculerCharge({ ...base, efficiencyRatio: -1 })).toBe('efficiency-not-positive')
    expect(calculerCharge({ ...base, efficiencyRatio: Number.NaN })).toBe('non-finite-value')
    expect(calculerCharge({ ...base, quantityReference: 0, efficiencyRatio: 1 })).toBe('quantity-reference-not-positive')
  })

  it('convertit les pourcentages déclarés : 110 % vaut 1,10', () => {
    expect(ratioDepuisPourcentage('110%')).toBeCloseTo(1.1)
    expect(ratioDepuisPourcentage('80 %')).toBeCloseTo(0.8)
    expect(() => ratioDepuisPourcentage('1.10')).toThrow()
  })
})
