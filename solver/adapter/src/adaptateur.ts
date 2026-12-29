// Adaptateur du solveur retenu (OR-Tools CP-SAT, ADR 0006) : processus Python isolé,
// piloté depuis le worker Node.js. Entrées et sorties sérialisées, aucun accès
// direct à la base. Toute solution est revérifiée par le domaine avant émission.

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

import { fingerprint } from '@mespa/contracts'
import type { SimulationInput, SolutionVerification } from '@mespa/contracts'
import { verifierPlan, verifyOriginalSolution, type PlanInput } from '@mespa/domain'

import {
  chargerCas,
  type CasIndustriel,
  type CasSolveur,
  type ResultatIndustriel,
  type ResultatSolveur,
  type SolverExecutionMetrics,
  type SortieAdaptateur,
} from './cas.js'
import { decoderResultatIndustriel, verifierResultatIndustriel } from './verification-industrielle.js'

export interface OptionsSolveur {
  /** Interpréteur Python à utiliser (défaut : venv du prototype, ou MESPA_PYTHON). */
  pythonPath?: string
  budgetSeconds?: number
  threads?: number
  seed?: number
  solveur?: 'cpsat' | 'pulp' | 'greedy'
  signal?: AbortSignal
  photographie?: SimulationInput
  caseFingerprint?: string
  checkedAt?: Date
  onSolverStart?: (pid: number) => void
}

export function verifyIndustrialOutput(
  input: SimulationInput,
  result: unknown,
  checkedAt: Date,
  execution?: { timeBudgetSeconds?: number },
): SolutionVerification {
  return verifyOriginalSolution({ input, result, checkedAt, execution })
}

const RACINE = fileURLToPath(new URL('../../..', import.meta.url))

function pythonParDefaut(): string {
  if (process.env.MESPA_PYTHON) return process.env.MESPA_PYTHON
  return process.platform === 'win32'
    ? join(RACINE, 'solver/prototype/.venv/Scripts/python.exe')
    : join(RACINE, 'solver/prototype/.venv/bin/python')
}

interface ExecutionPython {
  code: number
  stderr: string
}

async function executerPython(
  python: string,
  argumentsCli: string[],
  budget: number,
  signal: AbortSignal | undefined,
  onSolverStart: ((pid: number) => void) | undefined,
): Promise<ExecutionPython> {
  return new Promise<ExecutionPython>((resolu, rejete) => {
    const proc = spawn(python, argumentsCli, {
      cwd: join(RACINE, 'solver/prototype'),
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    if (proc.pid !== undefined) onSolverStart?.(proc.pid)
    let stderr = ''
    let settled = false
    let aborted = false
    let timedOut = false
    const terminer = (code: number) => {
      if (settled) return
      settled = true
      clearTimeout(minuteur)
      signal?.removeEventListener('abort', annuler)
      resolu({ code: aborted ? 130 : timedOut ? 124 : code, stderr: stderr.slice(0, 1000) })
    }
    const annuler = () => {
      aborted = true
      proc.kill('SIGTERM')
    }
    const minuteur = setTimeout(() => {
      timedOut = true
      proc.kill('SIGKILL')
    }, Math.max(1000, (budget + 5) * 1000))
    proc.stderr.on('data', data => (stderr += data))
    proc.on('error', erreur => {
      if (settled) return
      settled = true
      clearTimeout(minuteur)
      signal?.removeEventListener('abort', annuler)
      rejete(erreur)
    })
    proc.on('close', code => terminer(code ?? 1))
    if (signal?.aborted) annuler()
    else signal?.addEventListener('abort', annuler, { once: true })
  })
}

function lireMetriquesPython(path: string): Pick<SolverExecutionMetrics, 'solverWallTimeMs' | 'userCpuMs' | 'systemCpuMs' | 'maxRssKb'> {
  const value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  const nombre = (key: string): number | null => {
    const candidate = value[key]
    if (candidate === null) return null
    if (typeof candidate !== 'number' || !Number.isFinite(candidate) || candidate < 0) {
      throw new Error(`métrique solveur invalide: ${key}`)
    }
    return candidate
  }
  return {
    solverWallTimeMs: nombre('solverWallTimeMs'),
    userCpuMs: nombre('userCpuMs'),
    systemCpuMs: nombre('systemCpuMs'),
    maxRssKb: nombre('maxRssKb'),
  }
}

function decoderLegacy(value: unknown, caseId: string): ResultatSolveur {
  if (!value || typeof value !== 'object') throw new Error('résultat solveur invalide')
  const result = value as ResultatSolveur
  if (result.caseId !== caseId) throw new Error('caseId de résultat différent du cas')
  if (!['OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN'].includes(result.status)) throw new Error('statut solveur invalide')
  if (!Array.isArray(result.assignments) || !Array.isArray(result.unplaced) || typeof result.verified !== 'boolean') {
    throw new Error('affectations, motifs et preuve requis')
  }
  for (const assignment of result.assignments) {
    if (typeof assignment.jobId !== 'string' || typeof assignment.machine !== 'string' ||
      !Number.isSafeInteger(assignment.start) || !Number.isSafeInteger(assignment.end) || assignment.end <= assignment.start) {
      throw new Error('affectation de résultat invalide')
    }
  }
  return result
}

function sansAmorceReference(cas: CasSolveur | CasIndustriel): CasSolveur | CasIndustriel {
  if (!('format' in cas)) return cas
  return {
    ...cas,
    operations: cas.operations.map(operation => ({ ...operation, hintSegments: [], hintPlaced: undefined })),
    parameters: { ...cas.parameters, hintsEnabled: false },
  }
}

export function resoudre(cas: CasIndustriel, options?: OptionsSolveur): Promise<SortieAdaptateur<ResultatIndustriel>>
export function resoudre(cas: CasSolveur, options?: OptionsSolveur): Promise<SortieAdaptateur<ResultatSolveur>>
export function resoudre(casBrut: unknown, options?: OptionsSolveur): Promise<SortieAdaptateur<ResultatSolveur | ResultatIndustriel>>
export async function resoudre(casBrut: unknown, options: OptionsSolveur = {}): Promise<SortieAdaptateur<ResultatSolveur | ResultatIndustriel>> {
  let executionMetrics: SolverExecutionMetrics | undefined
  const avecMetriques = <T extends SortieAdaptateur<ResultatSolveur | ResultatIndustriel>>(sortie: T): T => executionMetrics
    ? Object.assign(sortie, { metrics: executionMetrics })
    : sortie
  let cas: CasSolveur | CasIndustriel
  try {
    const charge = chargerCas(casBrut)
    cas = options.caseFingerprint !== undefined && options.caseFingerprint === fingerprint(charge)
      ? charge
      : sansAmorceReference(charge)
  } catch (erreur) {
    return { ok: false, statut: 'INPUT_REJECTED', detail: (erreur as Error).message }
  }
  if (options.signal?.aborted) return { ok: false, statut: 'CANCELLED', detail: 'calcul annulé avant lancement' }

  const python = options.pythonPath ?? pythonParDefaut()
  const budget = options.budgetSeconds ?? ('format' in cas ? cas.parameters.timeBudgetSeconds : 30)
  const threads = options.threads ?? ('format' in cas ? cas.parameters.threads : 1)
  const seed = options.seed ?? ('format' in cas ? cas.parameters.seed : 0)
  const solveur = options.solveur ?? 'cpsat'
  const dossier = mkdtempSync(join(tmpdir(), 'mespa-cas-'))
  try {
    const casPath = join(dossier, 'cas.json')
    const outPath = join(dossier, 'sortie.json')
    const metricsPath = join(dossier, 'metriques.json')
    writeFileSync(casPath, JSON.stringify(cas), 'utf8')
    const processStarted = performance.now()
    const execution = await executerPython(
      python,
      [
        '-m', 'mespa_proto.cli',
        '--case', casPath,
        '--solver', solveur,
        '--time-limit', String(budget),
        '--threads', String(threads),
        '--seed', String(seed),
        '--output', outPath,
        '--metrics-output', metricsPath,
      ],
      budget,
      options.signal,
      options.onSolverStart,
    )
    executionMetrics = {
      wallTimeMs: performance.now() - processStarted,
      ...(existsSync(metricsPath) ? lireMetriquesPython(metricsPath) : {
        solverWallTimeMs: null,
        userCpuMs: null,
        systemCpuMs: null,
        maxRssKb: null,
      }),
      threads,
      seed,
      budgetSeconds: budget,
    }
    if (execution.code === 130) return avecMetriques({ ok: false, statut: 'CANCELLED', detail: 'calcul annulé' })
    if (execution.code === 124) return avecMetriques({ ok: false, statut: 'FAILED', detail: `processus solveur dépassé après ${budget} s de budget` })
    if (execution.code === 3) return avecMetriques({ ok: false, statut: 'INPUT_REJECTED', detail: execution.stderr || 'entrée refusée par le solveur' })
    if (execution.code === 2) return avecMetriques({ ok: false, statut: 'FAILED', detail: execution.stderr || 'solution rejetée par la vérification indépendante du prototype' })
    if (execution.code !== 0) return avecMetriques({ ok: false, statut: 'FAILED', detail: `CLI solveur exit ${execution.code}: ${execution.stderr}` })

    const brut: unknown = JSON.parse(readFileSync(outPath, 'utf8'))
    if ('format' in cas) {
      const original = options.photographie
        ? verifyIndustrialOutput(options.photographie, brut, options.checkedAt ?? new Date(), { timeBudgetSeconds: budget })
        : undefined
      if (original?.decision === 'REJECTED') {
        return avecMetriques({
          ok: false,
          statut: 'FAILED',
          detail: `solution originale invalide : ${original.violations.map(violation => violation.code).join(', ')}`,
          resultatBrut: brut,
          verification: original,
        })
      }
      const resultat = decoderResultatIndustriel(brut)
      if (resultat.caseId !== cas.caseId) return avecMetriques({ ok: false, statut: 'FAILED', detail: 'caseId de résultat différent du cas industriel' })
      const violations = verifierResultatIndustriel(cas, resultat)
      if (!resultat.verified || violations.length > 0) {
        return avecMetriques({ ok: false, statut: 'FAILED', detail: `solution industrielle invalide : ${violations.join(' | ') || 'preuve Python absente'}` })
      }
      if (original) {
        const normalized = {
          ...resultat,
          verified: true,
          complete: original.complete,
          engageable: original.engagementCandidate,
          verificationScope: 'original-snapshot' as const,
        }
        const verified = verifyIndustrialOutput(options.photographie!, normalized, options.checkedAt ?? new Date(), { timeBudgetSeconds: budget })
        if (verified.decision === 'REJECTED') {
          return avecMetriques({
            ok: false,
            statut: 'FAILED',
            detail: `solution normalisée invalide : ${verified.violations.map(violation => violation.code).join(', ')}`,
            resultatBrut: normalized,
            verification: verified,
          })
        }
        return avecMetriques({ ok: true, resultat: { ...normalized, verification: verified } })
      }
      return avecMetriques({ ok: true, resultat: { ...resultat, verified: true } })
    }

    const resultat = decoderLegacy(brut, cas.caseId)
    const violations = verifierAssignations(cas, resultat)
    if ((resultat.status === 'OPTIMAL' || resultat.status === 'FEASIBLE') && (!resultat.verified || violations.length > 0)) {
      return avecMetriques({ ok: false, statut: 'FAILED', detail: `solution invalide côté domaine : ${violations.map(v => v.code).join(', ')}` })
    }
    return avecMetriques({ ok: true, resultat: { ...resultat, verified: resultat.verified && violations.length === 0 } })
  } catch (erreur) {
    return avecMetriques({ ok: false, statut: 'FAILED', detail: `échec du processus solveur : ${(erreur as Error).message}` })
  } finally {
    rmSync(dossier, { recursive: true, force: true })
  }
}

/**
 * Vérification indépendante (domaine) d'une solution du solveur :
 * capacité machine, horizon et besoin historique traduit explicitement en phase run.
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
      phaseDurations: { setup: 0, startup: 0, run: j.duration, unallocated: 0 },
      workforce: j.workers ? [{ poolId: 'workforce', count: j.workers }] : [],
      workforcePhases: j.workers ? [{ poolId: 'workforce', setup: 0, startup: 0, run: j.workers }] : [],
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
      phases: { setup: 0, startup: 0, run: a.end - a.start, unallocated: 0 },
    })),
    workforcePools: cas.workforce
      ? [{ poolId: 'workforce', start: 0, end: cas.horizon, headcount: cas.workforce.capacity }]
      : [],
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: 0,
  }
  return verifierPlan(input).violations
}
