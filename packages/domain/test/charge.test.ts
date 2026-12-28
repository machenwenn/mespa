// CHG-01 : tableau de calcul de charge de docs/specs/metier.md, refus des entrées invalides.

import { describe, expect, it } from 'vitest'

import {
  calculerCharge,
  calculerChargeDetaillee,
  ErreurCharge,
  ratioDepuisPourcentage,
  VERSION_REGLE_CHARGE,
  type ChargeInput,
} from '../src/charge.js'

const base = { quantity: 20, quantityReference: 10, rawTimeSeconds: 3600, setupSeconds: 1800, startupSeconds: 0 }

function codeErreur(input: ChargeInput): string {
  try {
    calculerChargeDetaillee(input)
  } catch (erreur) {
    if (erreur instanceof ErreurCharge) return erreur.code
    throw erreur
  }
  throw new Error('charge invalide acceptée')
}

describe('CHG-01 · calcul de charge', () => {
  it('rejoue le tableau de la spécification', () => {
    expect(calculerCharge({ ...base, efficiencyRatio: 0.8 })).toBe(10800)
    expect(calculerCharge({ ...base, efficiencyRatio: 1.0 })).toBe(9000)
    expect(calculerCharge({ ...base, efficiencyRatio: 1.1 })).toBe(8346)
    expect(calculerCharge({ ...base, efficiencyRatio: 3.0 })).toBe(4200)
    expect(calculerCharge({ quantity: 5, quantityReference: 10, rawTimeSeconds: 3600, setupSeconds: 600, startupSeconds: 120, efficiencyRatio: 1.0 })).toBe(2520)
  })

  it('refuse ratio nul, négatif, absent ou non fini, et quantité de référence non positive', () => {
    expect(calculerCharge({ ...base, efficiencyRatio: 0 })).toBe('efficiency-not-positive')
    expect(calculerCharge({ ...base, efficiencyRatio: -1 })).toBe('efficiency-not-positive')
    expect(calculerCharge({ ...base, efficiencyRatio: Number.NaN })).toBe('non-finite-value')
    expect(calculerCharge({ ...base, quantityReference: 0, efficiencyRatio: 1 })).toBe('quantity-reference-not-positive')
    const sansEfficience = { ...base } as Partial<ChargeInput>
    delete sansEfficience.efficiencyRatio
    expect(codeErreur(sansEfficience as ChargeInput)).toBe('efficiency-required')
    const sansReference = { ...base, efficiencyRatio: 1 } as Partial<ChargeInput>
    delete sansReference.quantityReference
    expect(codeErreur(sansReference as ChargeInput)).toBe('quantity-reference-required')
  })

  it('convertit les pourcentages déclarés : 110 % vaut 1,10', () => {
    expect(ratioDepuisPourcentage('110%')).toBeCloseTo(1.1)
    expect(ratioDepuisPourcentage('80 %')).toBeCloseTo(0.8)
    expect(() => ratioDepuisPourcentage('1.10')).toThrow()
  })
})

describe('CHG-02 · détail, précision et refus de la charge', () => {
  it('calcule les cinq cas de la fiche et somme exactement les phases', () => {
    const cas = [
      { input: { quantity: 100, quantityReference: 10, rawTimeSeconds: 3600, setupSeconds: 0, startupSeconds: 0, efficiencyRatio: 1 }, total: 36_000 },
      { input: { ...base, efficiencyRatio: 0.8 }, total: 10_800 },
      { input: { ...base, efficiencyRatio: 1.1 }, total: 8_346 },
      { input: { ...base, efficiencyRatio: 3 }, total: 4_200 },
      { input: { quantity: 0.3, quantityReference: 0.1, rawTimeSeconds: 60, setupSeconds: 0, startupSeconds: 0, efficiencyRatio: 1 }, total: 180 },
    ]
    for (const casCourant of cas) {
      const detail = calculerChargeDetaillee(casCourant.input)
      expect(detail.totalSeconds).toBe(casCourant.total)
      expect(detail.remainingSeconds).toBe(casCourant.total)
      expect(detail.setupSeconds + detail.startupSeconds + detail.runSeconds).toBe(detail.totalSeconds)
      expect(detail.ruleVersion).toBe(VERSION_REGLE_CHARGE)
    }
    expect(calculerChargeDetaillee({ ...base, efficiencyRatio: 1.1 })).toMatchObject({
      totalSeconds: 8346,
      setupSeconds: 1800,
      startupSeconds: 0,
      runSeconds: 6546,
    })
  })

  it('contrôle une marche dérivée sans l’additionner au temps brut', () => {
    const input = { ...base, efficiencyRatio: 1, derivedRunSeconds: 7200 }
    expect(calculerChargeDetaillee(input)).toMatchObject({ totalSeconds: 9000, runSeconds: 7200 })
    expect(codeErreur({ ...input, derivedRunSeconds: 3600 })).toBe('derived-run-mismatch')
  })

  it('convertit uniquement une unité explicitement autorisée', () => {
    const input: ChargeInput = {
      quantity: 1,
      quantityUnit: 'kg',
      quantityReference: 10,
      quantityReferenceUnit: 'piece',
      rawTimeSeconds: 3600,
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      unitConversions: [{ fromUnit: 'kg', toUnit: 'piece', factor: 10 }],
    }
    expect(calculerChargeDetaillee(input).totalSeconds).toBe(3600)
    expect(codeErreur({ ...input, unitConversions: [] })).toBe('unit-mismatch')
    expect(codeErreur({ ...input, quantityReferenceUnit: undefined })).toBe('quantity-reference-unit-required')
  })

  it('refuse séparément débordement, durée fractionnaire et zéro non justifié', () => {
    expect(codeErreur({
      quantity: Number.MAX_VALUE,
      quantityReference: 1,
      rawTimeSeconds: Number.MAX_SAFE_INTEGER,
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
    })).toBe('numeric-overflow')
    expect(codeErreur({ ...base, efficiencyRatio: 1, setupSeconds: 0.5 })).toBe('non-integer-duration')
    expect(codeErreur({ ...base, efficiencyRatio: 1, rawTimeSeconds: 0, setupSeconds: 0 })).toBe('zero-charge-unjustified')
    expect(calculerChargeDetaillee({ ...base, quantity: 0, efficiencyRatio: 1, rawTimeSeconds: 0, setupSeconds: 0 }).totalSeconds).toBe(0)
  })
})
