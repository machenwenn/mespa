// Adaptateur du solveur retenu (OR-Tools CP-SAT, ADR 0006) : processus Python isolé,
// piloté depuis le worker Node.js. Entrées et sorties sérialisées, aucun accès
// direct à la base. Toute solution est revérifiée par le domaine avant émission.

import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { verifierPlan, type PlanInput } from '@mespa/domain'

import { chargerCas, type CasSolveur, type ResultatSolveur, type SortieAdaptateur } from './cas.js'

export interface OptionsSolveur {
  /** Interpréteur Python à utiliser (défaut : venv du prototype, ou MESPA_PYTHON). */
  pythonPath?: string
  budgetSeconds?: number
  threads?: number
  seed?: number
  solveur?: 'cpsat' | 'pulp' | 'greedy'
}

const RACINE = fileURLToPath(new URL('../../..', import.meta.url))

function pythonParDefaut(): string {
  if (process.env.MESPA_PYTHON) return process.env.MESPA_PYTHON
  return process.platform === 'win32'
    ? join(RACINE, 'solver/prototype/.venv/Scripts/python.exe')
    : join(RACINE, 'solver/prototype/.venv/bin/python')
}

/** Exécute le CLI du prototype sur un cas et retourne la sortie structurée. */
export async function resoudre(casBrut: unknown, options: OptionsSolveur = {}): Promise<SortieAdaptateur> {
  let cas: CasSolveur
  try {
    cas = chargerCas(casBrut)
  } catch (erreur) {
    return { ok: false, statut: 'INPUT_REJECTED', detail: (erreur as Error).message }
  }

  const python = options.pythonPath ?? pythonParDefaut()
  const budget = options.budgetSeconds ?? 30
  const threads = options.threads ?? 1
  const seed = options.seed ?? 0
  const solveur = options.solveur ?? 'cpsat'

  const dossier = mkdtempSync(join(tmpdir(), 'mespa-cas-'))
  try {
    const casPath = join(dossier, 'cas.json')
    const outPath = join(dossier, 'sortie.json')
    writeFileSync(casPath, JSON.stringify(casBrut), 'utf8')

    const code = await new Promise<number>((resolu, rejete) => {
      const proc = spawn(
        python,
        [
          '-m', 'mespa_proto.cli',
          '--case', casPath,
          '--solver', solveur,
          '--time-limit', String(budget),
          '--threads', String(threads),
          '--seed', String(seed),
          '--output', outPath,
        ],
        { cwd: join(RACINE, 'solver/prototype'), stdio: ['ignore', 'ignore', 'pipe'] },
      )
      let stderr = ''
      proc.stderr.on('data', d => (stderr += d))
      proc.on('error', rejete)
      proc.on('close', c => {
        if (c === 2) return resolu(2) // vérification indépendante refusée par le prototype
        if (c !== 0) return rejete(new Error(`CLI solveur exit ${c}: ${stderr.slice(0, 500)}`))
        resolu(0)
      })
    })

    if (code === 2) {
      return { ok: false, statut: 'FAILED', detail: 'solution rejetée par la vérification indépendante du prototype' }
    }

    const resultat = JSON.parse(readFileSync(outPath, 'utf8')) as ResultatSolveur
    // Double vérification côté domaine (MES-008) avant toute émission.
    const violations = verifierAssignations(cas, resultat)
    if ((resultat.status === 'OPTIMAL' || resultat.status === 'FEASIBLE') && violations.length > 0) {
      return { ok: false, statut: 'FAILED', detail: `solution invalide côté domaine : ${violations.map(v => v.code).join(', ')}` }
    }
    return { ok: true, resultat: { ...resultat, verified: resultat.verified && violations.length === 0 } }
  } finally {
    rmSync(dossier, { recursive: true, force: true })
  }
}

/**
 * Vérification indépendante (domaine) d'une solution du solveur :
 * capacité machine, horizon, capacité humaine agrégée.
 */
export function verifierAssignations(cas: CasSolveur, resultat: Pick<ResultatSolveur, 'assignments' | 'status'>) {
  const slots = Array.from({ length: cas.machineCount }, (_, i) => ({
    id: `M${i + 1}`,
    windows: [{ start: 0, end: cas.horizon }],
  }))
  const input: PlanInput = {
    horizonSeconds: cas.horizon,
    operations: cas.jobs.map(j => ({
      id: j.id,
      orderId: j.id,
      durationSeconds: j.duration,
      interruptible: false,
      minDelaySeconds: 0,
      slotIds: slots.map(s => s.id),
      setupSeconds: 0,
      workforce: j.workers ? [{ poolId: 'workforce', count: j.workers }] : [],
      started: false,
      urgent: false,
      createdSeconds: 0,
    })),
    slots,
    segments: resultat.assignments.map(a => ({
      operationId: a.jobId,
      slotId: a.machine,
      start: a.start + 0,
      end: a.end,
    })),
    workforcePools: cas.workforce
      ? [{ poolId: 'workforce', start: 0, end: cas.horizon, headcount: cas.workforce.capacity }]
      : [],
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: 0,
  }
  return verifierPlan(input).violations
}
