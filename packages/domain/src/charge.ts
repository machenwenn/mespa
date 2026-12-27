// Calcul de charge d'une opération (REQ-CALC-001 et 002, cas CHG-01).
// charge = réglage + démarrage + (quantité / quantitéDeRéférence) × tempsBrut / efficience
// La durée totale est arrondie à la seconde supérieure une seule fois, à la fin.

export const VERSION_REGLE_CHARGE = 'CHG-02-rationnel-v1' as const

export interface ConversionUnite {
  fromUnit: string
  toUnit: string
  factor: number
}

export interface ChargeInput {
  quantity: number
  quantityReference: number
  rawTimeSeconds: number
  setupSeconds: number
  startupSeconds: number
  efficiencyRatio: number
  quantityUnit?: string
  quantityReferenceUnit?: string
  unitConversions?: ConversionUnite[]
  derivedRunSeconds?: number
}

export type OrigineCharge =
  | 'charge-calculee'
  | 'reste-valide'
  | 'quantite-restante'
  | 'travail-consomme'
  | 'reservation-incertaine'

export interface ChargeDetail {
  totalSeconds: number
  setupSeconds: number
  startupSeconds: number
  runSeconds: number
  remainingSeconds: number
  origin: OrigineCharge
  reservationConservee: boolean
  ruleVersion: typeof VERSION_REGLE_CHARGE
}

export type ChargeError =
  | 'quantity-reference-required'
  | 'quantity-reference-not-positive'
  | 'efficiency-required'
  | 'efficiency-not-positive'
  | 'non-finite-value'
  | 'negative-duration'
  | 'non-integer-duration'
  | 'numeric-overflow'
  | 'zero-charge-unjustified'
  | 'unit-required'
  | 'quantity-reference-unit-required'
  | 'unit-ambiguous'
  | 'unit-mismatch'
  | 'unit-conversion-ambiguous'
  | 'derived-run-mismatch'
  | 'duplicate-work-order'
  | 'duplicate-operation'
  | 'work-order-not-found'
  | 'progress-exceeds-quantity'
  | 'produced-quantity-required'
  | 'remaining-validation-required'
  | 'invalid-remaining-time'
  | 'progress-required'
  | 'work-order-id-required'
  | 'operation-id-required'
  | 'invalid-completed-phase'
  | 'invalid-progress-timestamp'
  | 'charge-detail-mismatch'
  | 'progress-inconsistent'
  | 'unexpected-progress'
  | 'charge-rule-stale'

export class ErreurCharge extends Error {
  readonly name = 'ErreurCharge'

  constructor(
    readonly code: ChargeError,
    message: string,
    readonly operationId?: string,
    readonly orderId?: string,
  ) {
    super(message)
  }
}

interface Rationnel {
  numerateur: bigint
  denominateur: bigint
}

function pgcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a
  let y = b < 0n ? -b : b
  while (y !== 0n) {
    const reste = x % y
    x = y
    y = reste
  }
  return x || 1n
}

function reduire(valeur: Rationnel): Rationnel {
  const diviseur = pgcd(valeur.numerateur, valeur.denominateur)
  return { numerateur: valeur.numerateur / diviseur, denominateur: valeur.denominateur / diviseur }
}

function rationnel(valeur: number): Rationnel {
  const texte = Math.abs(valeur).toString().toLowerCase()
  const [mantisse = '0', exposantTexte = '0'] = texte.split('e')
  const [entier = '0', decimale = ''] = mantisse.split('.')
  const exposant = Number(exposantTexte)
  let numerateur = BigInt(`${entier}${decimale}`)
  let denominateur = 10n ** BigInt(decimale.length)
  if (exposant > 0) numerateur *= 10n ** BigInt(exposant)
  if (exposant < 0) denominateur *= 10n ** BigInt(-exposant)
  if (valeur < 0) numerateur = -numerateur
  return reduire({ numerateur, denominateur })
}

function additionner(a: Rationnel, b: Rationnel): Rationnel {
  return reduire({
    numerateur: a.numerateur * b.denominateur + b.numerateur * a.denominateur,
    denominateur: a.denominateur * b.denominateur,
  })
}

function multiplier(a: Rationnel, b: Rationnel): Rationnel {
  return reduire({ numerateur: a.numerateur * b.numerateur, denominateur: a.denominateur * b.denominateur })
}

function diviser(a: Rationnel, b: Rationnel): Rationnel {
  return reduire({ numerateur: a.numerateur * b.denominateur, denominateur: a.denominateur * b.numerateur })
}

function plafond(valeur: Rationnel): bigint {
  if (valeur.numerateur <= 0n) return 0n
  return (valeur.numerateur + valeur.denominateur - 1n) / valeur.denominateur
}

function validerUnite(unite: string, code: ChargeError): void {
  if (!unite || unite.trim() !== unite || unite.trim().length === 0) {
    throw new ErreurCharge(code, `unité ambiguë : ${JSON.stringify(unite)}`)
  }
}

function facteurConversion(input: ChargeInput): Rationnel {
  const conversions = input.unitConversions ?? []
  for (const conversion of conversions) {
    validerUnite(conversion.fromUnit, 'unit-ambiguous')
    validerUnite(conversion.toUnit, 'unit-ambiguous')
    if (!Number.isFinite(conversion.factor) || conversion.factor <= 0) {
      throw new ErreurCharge('non-finite-value', `facteur de conversion invalide : ${conversion.factor}`)
    }
  }
  const from = input.quantityUnit!
  const to = input.quantityReferenceUnit!
  if (from === to) return rationnel(1)
  const directs = conversions.filter(c => c.fromUnit === from && c.toUnit === to)
  const inverses = conversions.filter(c => c.fromUnit === to && c.toUnit === from)
  if (directs.length + inverses.length === 0) {
    throw new ErreurCharge('unit-mismatch', `conversion absente de ${from} vers ${to}`)
  }
  if (directs.length + inverses.length !== 1) {
    throw new ErreurCharge('unit-conversion-ambiguous', `plusieurs conversions de ${from} vers ${to}`)
  }
  const direct = directs[0]
  const conversion = direct ?? inverses[0]!
  const facteur = rationnel(conversion.factor)
  return direct ? facteur : diviser(rationnel(1), facteur)
}

export function calculerChargeDetaillee(input: ChargeInput): ChargeDetail {
  if (input.quantityReference === undefined || input.quantityReference === null) {
    throw new ErreurCharge('quantity-reference-required', 'quantité de référence absente')
  }
  if (input.efficiencyRatio === undefined || input.efficiencyRatio === null) {
    throw new ErreurCharge('efficiency-required', 'efficience absente')
  }
  const valeurs = [
    input.quantity,
    input.quantityReference,
    input.rawTimeSeconds,
    input.setupSeconds,
    input.startupSeconds,
    input.efficiencyRatio,
  ]
  if (!valeurs.every(Number.isFinite)) {
    throw new ErreurCharge('non-finite-value', 'toutes les valeurs de charge doivent être finies')
  }
  if (input.quantityReference <= 0) {
    throw new ErreurCharge('quantity-reference-not-positive', 'quantité de référence positive exigée')
  }
  if (input.efficiencyRatio <= 0) {
    throw new ErreurCharge('efficiency-not-positive', 'efficience positive exigée')
  }
  if (input.rawTimeSeconds < 0 || input.setupSeconds < 0 || input.startupSeconds < 0 || input.quantity < 0) {
    throw new ErreurCharge('negative-duration', 'quantité et durées négatives refusées')
  }
  if (![input.rawTimeSeconds, input.setupSeconds, input.startupSeconds].every(Number.isInteger)) {
    throw new ErreurCharge('non-integer-duration', 'les temps bruts et phases initiales doivent être entiers')
  }
  if (![input.rawTimeSeconds, input.setupSeconds, input.startupSeconds].every(Number.isSafeInteger)) {
    throw new ErreurCharge('numeric-overflow', 'une durée source dépasse la précision entière sûre')
  }

  const unitesDeclarees =
    input.quantityUnit !== undefined ||
    input.quantityReferenceUnit !== undefined ||
    (input.unitConversions?.length ?? 0) > 0
  let quantite = rationnel(input.quantity)
  if (unitesDeclarees) {
    if (input.quantityUnit === undefined) throw new ErreurCharge('unit-required', 'unité de la quantité absente')
    if (input.quantityReferenceUnit === undefined) {
      throw new ErreurCharge('quantity-reference-unit-required', 'unité de la quantité de référence absente')
    }
    validerUnite(input.quantityUnit, 'unit-ambiguous')
    validerUnite(input.quantityReferenceUnit, 'unit-ambiguous')
    quantite = multiplier(quantite, facteurConversion(input))
  }

  const brut = rationnel(input.rawTimeSeconds)
  const reference = rationnel(input.quantityReference)
  const efficience = rationnel(input.efficiencyRatio)
  const marche = diviser(multiplier(quantite, brut), multiplier(reference, efficience))
  const reglage = rationnel(input.setupSeconds)
  const demarrage = rationnel(input.startupSeconds)
  const totalExact = additionner(additionner(reglage, demarrage), marche)
  const totalArrondi = plafond(totalExact)
  if (totalArrondi > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ErreurCharge('numeric-overflow', 'charge supérieure à la capacité entière sûre')
  }
  if (totalArrondi === 0n && input.quantity > 0) {
    throw new ErreurCharge('zero-charge-unjustified', 'charge nulle non justifiée pour une quantité positive')
  }

  const reglageArrondi = BigInt(input.setupSeconds)
  const demarrageArrondi = BigInt(input.startupSeconds)
  const marcheArrondie = totalArrondi - reglageArrondi - demarrageArrondi
  if (marcheArrondie < 0n || marcheArrondie > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ErreurCharge('numeric-overflow', 'répartition des phases hors capacité entière sûre')
  }
  const runSeconds = Number(marcheArrondie)
  if (input.derivedRunSeconds !== undefined) {
    if (!Number.isSafeInteger(input.derivedRunSeconds) || input.derivedRunSeconds < 0) {
      throw new ErreurCharge('non-integer-duration', 'marche dérivée entière positive ou nulle exigée')
    }
    if (input.derivedRunSeconds !== runSeconds) {
      throw new ErreurCharge(
        'derived-run-mismatch',
        `marche dérivée ${input.derivedRunSeconds} ≠ marche calculée ${runSeconds}`,
      )
    }
  }

  const totalSeconds = Number(totalArrondi)
  return {
    totalSeconds,
    setupSeconds: input.setupSeconds,
    startupSeconds: input.startupSeconds,
    runSeconds,
    remainingSeconds: totalSeconds,
    origin: 'charge-calculee',
    reservationConservee: false,
    ruleVersion: VERSION_REGLE_CHARGE,
  }
}

/** Convertit un pourcentage déclaré à l'entrée : 110 % vaut 1,10. Jamais d'unité déduite. */
export function ratioDepuisPourcentage(texte: string): number {
  const m = texte.trim().match(/^(\d+(?:[.,]\d+)?)\s?%$/)
  if (!m) throw new Error(`pourcentage attendu, reçu « ${texte} »`)
  return Number(m[1]!.replace(',', '.')) / 100
}

/** Calcule la charge en secondes entières, arrondie une seule fois à la seconde supérieure. */
export function calculerCharge(input: ChargeInput): number | ChargeError {
  try {
    return calculerChargeDetaillee(input).totalSeconds
  } catch (erreur) {
    if (erreur instanceof ErreurCharge) return erreur.code
    throw erreur
  }
}
