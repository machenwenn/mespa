import { calculerCharge, type ChargeError } from './charge.js'

export interface BesoinEffectifGamme {
  poolId: string
  setup: number
  startup: number
  run: number
}

export interface PredecesseurGamme {
  code: string
  delaySeconds: number
  delayUnit: 'second'
  maxDelaySeconds?: number
}

export interface EtapeGamme {
  code: string
  position: number
  quantityReference: number
  quantityUnit: string
  rawTimeSeconds: number
  rawTimeUnit: 'second'
  setupSeconds: number
  startupSeconds: number
  efficiencyRatio: number
  efficiencyUnit: 'ratio'
  interruptible: boolean
  pauseRule: 'AUCUNE' | 'PAUSES_EXCLUES'
  setupKey?: string
  slotIds: string[]
  groupIds?: string[]
  workforce: BesoinEffectifGamme[]
  predecessors: PredecesseurGamme[]
}

export interface DefinitionGamme {
  unit: string
  validFrom?: Date
  validTo?: Date
  steps: EtapeGamme[]
}

export interface DiagnosticGamme {
  code:
    | 'STEP_INCOMPLETE'
    | 'GAMME_ABSENTE'
    | 'DUPLICATE_STEP'
    | 'UNIT_UNKNOWN'
    | 'INTERVAL_INVALID'
    | 'INVALID_DURATION'
    | 'REFERENCE_UNKNOWN'
    | 'CYCLE_DETECTED'
  stepCode?: string
  detail: string
}

function finiePositive(valeur: number, strict = false): boolean {
  return Number.isFinite(valeur) && (strict ? valeur > 0 : valeur >= 0)
}

export function validerDefinitionGamme(definition: DefinitionGamme): DiagnosticGamme[] {
  const diagnostics: DiagnosticGamme[] = []
  const ajouter = (code: DiagnosticGamme['code'], detail: string, stepCode?: string) => {
    diagnostics.push(stepCode ? { code, detail, stepCode } : { code, detail })
  }
  if (!definition.unit.trim()) ajouter('UNIT_UNKNOWN', 'unité article obligatoire')
  if (definition.validFrom && definition.validTo && definition.validTo <= definition.validFrom) {
    ajouter('INTERVAL_INVALID', 'la fin de validité doit être postérieure au début')
  }
  if (definition.steps.length === 0) ajouter('STEP_INCOMPLETE', 'une gamme publiée doit contenir au moins une étape')

  const codes = new Set<string>()
  const positions = new Set<number>()
  for (const step of definition.steps) {
    if (!step.code.trim() || !Number.isInteger(step.position) || step.position <= 0 || step.slotIds.length + (step.groupIds?.length ?? 0) === 0) {
      ajouter('STEP_INCOMPLETE', 'code, position positive et au moins un slot ou groupe sont obligatoires', step.code)
    }
    if (new Set(step.groupIds ?? []).size !== (step.groupIds?.length ?? 0)) {
      ajouter('STEP_INCOMPLETE', 'les groupes d’alternatives ne doivent pas être dupliqués', step.code)
    }
    if (codes.has(step.code) || positions.has(step.position)) {
      ajouter('DUPLICATE_STEP', 'code et position doivent être uniques dans la gamme', step.code)
    }
    codes.add(step.code)
    positions.add(step.position)
    if (step.quantityUnit !== definition.unit) {
      ajouter('UNIT_UNKNOWN', `unité ${step.quantityUnit} incompatible avec ${definition.unit}`, step.code)
    }
    if (step.rawTimeUnit !== 'second' || step.efficiencyUnit !== 'ratio') {
      ajouter('UNIT_UNKNOWN', 'les durées sont en secondes et l’efficience en ratio explicite', step.code)
    }
    if (!finiePositive(step.quantityReference, true) || !finiePositive(step.rawTimeSeconds) ||
      !finiePositive(step.setupSeconds) || !finiePositive(step.startupSeconds) ||
      !finiePositive(step.efficiencyRatio, true)) {
      ajouter('INVALID_DURATION', 'quantités, durées et efficience doivent être finies et positives', step.code)
    }
    const pools = new Set<string>()
    for (const besoin of step.workforce) {
      if (pools.has(besoin.poolId)) ajouter('STEP_INCOMPLETE', `besoin dupliqué pour le groupe ${besoin.poolId}`, step.code)
      pools.add(besoin.poolId)
      if (![besoin.setup, besoin.startup, besoin.run].every(v => Number.isInteger(v) && v >= 0)) {
        ajouter('STEP_INCOMPLETE', 'les besoins par phase sont des effectifs entiers positifs ou nuls', step.code)
      }
    }
    const predecesseurs = new Set<string>()
    for (const predecesseur of step.predecessors) {
      if (predecesseurs.has(predecesseur.code)) {
        ajouter('DUPLICATE_STEP', `prédécesseur ${predecesseur.code} dupliqué`, step.code)
      }
      predecesseurs.add(predecesseur.code)
      if (predecesseur.delayUnit !== 'second' || !Number.isInteger(predecesseur.delaySeconds) || predecesseur.delaySeconds < 0) {
        ajouter('INVALID_DURATION', 'délai entier en secondes positives ou nulles exigé', step.code)
      }
      if (predecesseur.maxDelaySeconds !== undefined && (
        !Number.isInteger(predecesseur.maxDelaySeconds) || predecesseur.maxDelaySeconds < predecesseur.delaySeconds
      )) {
        ajouter('INVALID_DURATION', 'délai maximal entier au moins égal au délai minimal exigé', step.code)
      }
    }
  }

  for (const step of definition.steps) {
    for (const predecesseur of step.predecessors) {
      if (!codes.has(predecesseur.code)) {
        ajouter('REFERENCE_UNKNOWN', `prédécesseur ${predecesseur.code} absent de la gamme`, step.code)
      }
    }
  }

  const etat = new Map<string, 'gris' | 'noir'>()
  const parCode = new Map(definition.steps.map(step => [step.code, step]))
  const pile: string[] = []
  let cheminCycle: string[] = []
  const visite = (code: string): boolean => {
    if (etat.get(code) === 'noir') return true
    if (etat.get(code) === 'gris') return false
    etat.set(code, 'gris')
    pile.push(code)
    for (const predecesseur of parCode.get(code)?.predecessors ?? []) {
      if (etat.get(predecesseur.code) === 'gris') {
        const debut = pile.indexOf(predecesseur.code)
        cheminCycle = [...pile.slice(debut), predecesseur.code]
        return false
      }
      if (parCode.has(predecesseur.code) && !visite(predecesseur.code)) return false
    }
    pile.pop()
    etat.set(code, 'noir')
    return true
  }
  for (const code of codes) {
    if (!visite(code)) {
      const chemin = cheminCycle.length > 0 ? cheminCycle.join(' → ') : code
      ajouter('CYCLE_DETECTED', `cycle de précédence : ${chemin}`, code)
      break
    }
  }
  return diagnostics
}

export function chargeEtapeGamme(quantity: number, step: EtapeGamme): number | ChargeError {
  return calculerCharge({
    quantity,
    quantityReference: step.quantityReference,
    rawTimeSeconds: step.rawTimeSeconds,
    setupSeconds: step.setupSeconds,
    startupSeconds: step.startupSeconds,
    efficiencyRatio: step.efficiencyRatio,
  })
}
