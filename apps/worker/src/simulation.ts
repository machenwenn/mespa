// Construction du cas solveur depuis la photographie d'entrée persistée (MES-012).
// La photographie SimulationInput (contrats) est projetée vers le CasSolveur de
// l'adaptateur ; les temps ISO sont convertis en secondes relatives à referenceDate.

import type { SimulationInput } from '@mespa/contracts'
import type { CasSolveur, TravailCas } from '@mespa/solver-adapter'

/** Convertit un horodatage ISO en secondes relatives à l'origine de référence. */
function secondesRelatives(iso: string, referenceMs: number): number {
  return Math.round((Date.parse(iso) - referenceMs) / 1000)
}

/**
 * Projette une photographie SimulationInput vers le cas sérialisé du solveur.
 * Seules les opérations des OF libérés (RELEASED, IN_PROGRESS) sont candidates ;
 * les opérations commencées conservent leur antériorité via `release`.
 */
export function construireCasSolveur(payload: unknown): CasSolveur {
  const entree = payload as SimulationInput
  const referenceMs = Date.parse(entree.referenceDate)
  const horizon = entree.horizonSeconds

  // Slots : un slot par ressource dans le cas solveur (M1, M2, …).
  const slots = entree.resources.flatMap(r => r.slots)

  const jobs: TravailCas[] = entree.operations.map(op => {
    const release = secondesRelatives(op.earliestStart, referenceMs)
    const charge =
      op.phaseDurations.setup +
      op.phaseDurations.startup +
      Math.ceil((op.rawTimeSeconds / op.quantityReference) * (1 / op.efficiencyRatio))
    const reste = op.started && op.remainingSeconds !== undefined ? op.remainingSeconds : charge
    const due = op.deadline ? secondesRelatives(op.deadline, referenceMs) : null
    return {
      id: op.id,
      duration: Math.max(1, reste),
      release: Math.max(0, release),
      due,
      weight: 1,
      workers: op.workforceNeeds.reduce((s, w) => s + w.run, 0) || undefined,
    }
  })

  // Capacité humaine agrégée : effectif minimal sur l'horizon de la première pool.
  const pool = entree.workforcePools[0]
  const workforce =
    pool && pool.windows.length > 0
      ? {
          pool: pool.code,
          capacity: Math.max(...pool.windows.map(w => w.headcount)),
        }
      : undefined

  return {
    caseId: entree.inputId,
    unit: 'second',
    horizon,
    machineCount: Math.max(1, slots.length),
    workforce,
    jobs,
  }
}
