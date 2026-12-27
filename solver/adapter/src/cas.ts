// Cas sérialisé échangé avec le solveur isolé (solver/prototype, ADR 0006).
// Temps en secondes relatives à l'origine du cas ; aucune entrée ne devient
// une commande shell (le cas transite par un fichier temporaire).

export interface TravailCas {
  id: string
  duration: number
  priority?: number
  due?: number | null
  weight?: number
  release?: number
  workers?: number
}

export interface CasSolveur {
  caseId: string
  unit: 'second'
  horizon: number
  machineCount: number
  workforce?: { pool: string; capacity: number }
  jobs: TravailCas[]
  expected?: Record<string, unknown>
}

export interface Affectation {
  jobId: string
  machine: string
  start: number
  end: number
}

export interface TravailNonPlace {
  jobId: string
  reason: string
}

export interface ResultatSolveur {
  caseId: string
  solver: { name: string; version: string }
  status: 'OPTIMAL' | 'FEASIBLE' | 'INFEASIBLE' | 'UNKNOWN'
  assignments: Affectation[]
  unplaced: TravailNonPlace[]
  indicators: { weightedTardiness: number; makespan: number; placedJobs: number; unplacedJobs: number }
  parameters: Record<string, unknown>
  timing: { wallTimeSec: number; solveTimeSec: number }
  verified: boolean
}

export type StatutEntree = 'INPUT_REJECTED' | 'FAILED' | 'CANCELLED'

export type SortieAdaptateur =
  | { ok: true; resultat: ResultatSolveur }
  | { ok: false; statut: StatutEntree; detail: string }

/** Charge et valide un cas JSON (unité second, durées positives, horizon positif). */
export function chargerCas(json: unknown): CasSolveur {
  const cas = json as CasSolveur
  if (!cas || cas.unit !== 'second') throw new Error("le cas exige unit: 'second'")
  if (!Number.isInteger(cas.horizon) || cas.horizon <= 0) throw new Error('horizon entier positif exigé')
  if (!Number.isInteger(cas.machineCount) || cas.machineCount < 1) throw new Error('machineCount >= 1 exigé')
  if (!Array.isArray(cas.jobs)) throw new Error('jobs requis')
  for (const job of cas.jobs) {
    if (!job.id || !Number.isInteger(job.duration) || job.duration <= 0) {
      throw new Error(`travail invalide : ${JSON.stringify(job)}`)
    }
    // Refus d'entrée : un travail doit tenir dans l'horizon depuis sa disponibilité.
    if ((job.release ?? 0) + job.duration > cas.horizon) {
      throw new Error(`travail ${job.id} hors horizon (${(job.release ?? 0) + job.duration} > ${cas.horizon})`)
    }
  }
  return cas
}
