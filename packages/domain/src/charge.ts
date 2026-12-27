// Calcul de charge d'une opération (REQ-CALC-001 et 002, cas CHG-01).
// charge = réglage + démarrage + (quantité / quantitéDeRéférence) × tempsBrut / efficience
// La durée totale est arrondie à la seconde supérieure une seule fois, à la fin.

export interface ChargeInput {
  quantity: number
  quantityReference: number
  rawTimeSeconds: number
  setupSeconds: number
  startupSeconds: number
  efficiencyRatio: number
}

export type ChargeError =
  | 'quantity-reference-not-positive'
  | 'efficiency-not-positive'
  | 'non-finite-value'
  | 'negative-duration'

/** Convertit un pourcentage déclaré à l'entrée : 110 % vaut 1,10. Jamais d'unité déduite. */
export function ratioDepuisPourcentage(texte: string): number {
  const m = texte.trim().match(/^(\d+(?:[.,]\d+)?)\s?%$/)
  if (!m) throw new Error(`pourcentage attendu, reçu « ${texte} »`)
  return Number(m[1]!.replace(',', '.')) / 100
}

/** Calcule la charge en secondes entières, arrondie une seule fois à la seconde supérieure. */
export function calculerCharge(input: ChargeInput): number | ChargeError {
  const { quantity, quantityReference, rawTimeSeconds, setupSeconds, startupSeconds, efficiencyRatio } = input
  if (![quantity, quantityReference, rawTimeSeconds, setupSeconds, startupSeconds, efficiencyRatio].every(Number.isFinite)) {
    return 'non-finite-value'
  }
  if (quantityReference <= 0) return 'quantity-reference-not-positive'
  if (efficiencyRatio <= 0) return 'efficiency-not-positive'
  if (rawTimeSeconds < 0 || setupSeconds < 0 || startupSeconds < 0 || quantity < 0) return 'negative-duration'
  const total = setupSeconds + startupSeconds + (quantity / quantityReference) * rawTimeSeconds / efficiencyRatio
  return Math.ceil(total)
}
