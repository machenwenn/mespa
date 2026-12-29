// Traitement des jobs de simulation par le worker (MES-012).
// Bail avec renouvellement, fencing à l'écriture, annulation cooperative (JOB-01).
// La photographie d'entrée est relue dans une transaction cohérente avant calcul (SIM-01).

import { performance } from 'node:perf_hooks'

import type { Pool } from 'pg'

import {
  ErreurSimulationInput,
  empreinteMetierSimulation,
  empreinteParametresSimulation,
  fingerprint,
  lireSimulationInput,
  validerSimulationInputCourante,
  type SimulationInput,
  type SolutionVerification,
} from '@mespa/contracts'
import { ErreurCharge, verifyOriginalSolution } from '@mespa/domain'
import {
  acquerirBailJob,
  annulerJob,
  echouerJob,
  enTransaction,
  lireEntreeSimulation,
  lireJob,
  lireSimulation,
  persisterResultatJob,
  persisterVerificationRefuseeJob,
  renouvelerBailJob,
  transitionSimulation,
  type JobRow,
} from '@mespa/persistence'
import {
  resoudre,
  type CasIndustriel,
  type OptionsSolveur,
  type ResultatIndustriel,
  type SortieAdaptateur,
} from '@mespa/solver-adapter'

import { construireCasSolveur } from './simulation.js'

export type WorkerResolver = (
  cas: CasIndustriel,
  options?: OptionsSolveur,
) => Promise<SortieAdaptateur<ResultatIndustriel>>

export interface OptionsWorker {
  /** Durée du bail en secondes (défaut 30 s, renouvelé pendant le calcul). */
  leaseSeconds?: number
  /** Budget solveur en secondes par tentative. */
  budgetSeconds?: number
  /** Interpréteur Python (défaut : résolution de l'adaptateur). */
  pythonPath?: string
  /** Une seule itération puis arrêt (tests, MESPA_WORKER_ONCE). */
  once?: boolean
  onSolverStart?: (jobId: string, pid: number) => void
  resolveur?: WorkerResolver
  now?: () => Date
}

const LEASE_DEFAUT_S = 30

export interface ResultatTraitement {
  jobId: string
  issue: 'succeeded' | 'failed' | 'stale' | 'cancelled' | 'aucun_job'
  detail?: string
}

/**
 * Traite un job de simulation de bout en bout :
 * 1. acquisition du bail (ou reprise d'un bail expiré),
 * 2. relecture cohérente de l'entrée et vérification que le brouillon est toujours DRAFT,
 * 3. exécution du solveur avec renouvellement du bail,
 * 4. persistance du résultat sous contrôle du fencing.
 */
export async function traiterProchainJob(
  pool: Pool,
  workerId: string,
  options: OptionsWorker = {},
): Promise<ResultatTraitement> {
  const leaseSeconds = options.leaseSeconds ?? LEASE_DEFAUT_S

  // 1. Acquisition du bail dans une transaction courte.
  const client = await pool.connect()
  let bail: { job: JobRow; leaseToken: number } | undefined
  try {
    await client.query('BEGIN')
    bail = await acquerirBailJob(client, workerId, leaseSeconds)
    await client.query('COMMIT')
  } catch (erreur) {
    await client.query('ROLLBACK')
    throw erreur
  } finally {
    client.release()
  }

  if (!bail) return { jobId: '', issue: 'aucun_job' }

  const { job, leaseToken } = bail
  const metrics: Record<string, unknown> = {
    queueMs: Math.max(0, job.updatedAt.getTime() - job.createdAt.getTime()),
    workerId,
    attempt: job.attempt,
    modelMs: null,
    solver: null,
    verificationMs: null,
    persistenceMs: null,
  }

  // Arrêt coopératif : renouveller le bail pendant que le solveur tourne.
  let bailPerdu = false
  const calculAnnulation = new AbortController()
  const minuteur = setInterval(() => {
    void pool
      .connect()
      .then(async c => {
        try {
          const ok = await renouvelerBailJob(c, job.id, workerId, leaseToken, leaseSeconds)
          if (!ok) {
            bailPerdu = true
            calculAnnulation.abort()
          }
        } finally {
          c.release()
        }
      })
      .catch(() => {
        bailPerdu = true
        calculAnnulation.abort()
      })
  }, Math.max(1000, (leaseSeconds * 1000) / 3))

  try {
    // 2. Relecture cohérente : le brouillon doit être DRAFT et l'entrée inchangée.
    const verification = await verifierBrouillonEncours(pool, job)
    if (verification !== 'ok') {
      clearInterval(minuteur)
      return { jobId: job.id, issue: verification === 'cancelled' ? 'cancelled' : 'stale', detail: verification }
    }

    // 3. Exécution du solveur sur le cas construit depuis la photographie persistée.
    const entree = await lireEntreeCourante(pool, job)
    if (!entree) {
      clearInterval(minuteur)
      await marquerEchec(pool, job.id, workerId, leaseToken, 'entrée de simulation introuvable')
      return { jobId: job.id, issue: 'failed', detail: 'entrée introuvable' }
    }

    let cas: ReturnType<typeof construireCasSolveur>
    let entreeValidee: SimulationInput
    const modelStarted = performance.now()
    try {
      cas = construireCasSolveur(entree.payload)
      entreeValidee = validerSimulationInputCourante(entree.payload)
      metrics.modelMs = performance.now() - modelStarted
    } catch (erreur) {
      metrics.modelMs = performance.now() - modelStarted
      clearInterval(minuteur)
      if (erreur instanceof ErreurCharge || erreur instanceof ErreurSimulationInput) {
        await marquerEchec(pool, job.id, workerId, leaseToken, `${erreur.code} : ${erreur.message}`)
        return { jobId: job.id, issue: 'failed', detail: erreur.code }
      }
      throw erreur
    }
    const resolveur = options.resolveur ?? resoudre
    let sortie: SortieAdaptateur<ResultatIndustriel> = bailPerdu
      ? { ok: false, statut: 'CANCELLED', detail: 'bail perdu avant calcul' }
      : await resolveur(cas, {
          pythonPath: options.pythonPath,
          budgetSeconds: options.budgetSeconds ?? entreeValidee.parameters.timeBudgetSeconds,
          threads: entreeValidee.parameters.threads,
          seed: entreeValidee.parameters.seed,
          signal: calculAnnulation.signal,
          onSolverStart: options.onSolverStart ? pid => options.onSolverStart!(job.id, pid) : undefined,
          photographie: entreeValidee,
          caseFingerprint: fingerprint(cas),
        })
    metrics.solver = sortie.metrics ?? null

    clearInterval(minuteur)

    if (bailPerdu) {
      return { jobId: job.id, issue: 'stale', detail: 'bail perdu pendant le calcul' }
    }

    if (!sortie.ok) {
      if (sortie.verification && 'resultatBrut' in sortie) {
        const ecriture = await ecrireVerificationRefusee(
          pool,
          job.id,
          workerId,
          leaseToken,
          sortie.resultatBrut,
          sortie.verification,
          sortie.detail,
          metrics,
        )
        if (ecriture === 'ok') return { jobId: job.id, issue: 'failed', detail: sortie.detail }
        return { jobId: job.id, issue: ecriture, detail: 'écriture refusée par le fencing' }
      }
      const issue = sortie.statut === 'CANCELLED' ? 'cancelled' : 'failed'
      await marquerEchec(pool, job.id, workerId, leaseToken, sortie.detail)
      return { jobId: job.id, issue, detail: sortie.detail }
    }

    const checkedAt = options.now?.() ?? new Date()
    const execution = { timeBudgetSeconds: options.budgetSeconds ?? entreeValidee.parameters.timeBudgetSeconds }
    const verificationStarted = performance.now()
    const preliminary = verifyOriginalSolution({ input: entreeValidee, result: sortie.resultat, checkedAt, execution })
    metrics.verificationMs = performance.now() - verificationStarted
    if (preliminary.decision === 'REJECTED') {
      const detail = `solution originale invalide : ${preliminary.violations.map(violation => violation.code).join(', ')}`
      const ecriture = await ecrireVerificationRefusee(pool, job.id, workerId, leaseToken, sortie.resultat, preliminary, detail, metrics)
      if (ecriture === 'ok') return { jobId: job.id, issue: 'failed', detail }
      return { jobId: job.id, issue: ecriture, detail: 'écriture refusée par le fencing' }
    }
    const normalized = {
      ...sortie.resultat,
      verified: true,
      complete: preliminary.complete,
      engageable: preliminary.engagementCandidate,
      verificationScope: 'original-snapshot' as const,
    }
    const finalVerificationStarted = performance.now()
    const decisionFinale = verifyOriginalSolution({ input: entreeValidee, result: normalized, checkedAt, execution })
    metrics.verificationMs = (metrics.verificationMs as number) + (performance.now() - finalVerificationStarted)
    if (decisionFinale.decision === 'REJECTED') {
      const detail = `solution normalisée invalide : ${decisionFinale.violations.map(violation => violation.code).join(', ')}`
      const ecriture = await ecrireVerificationRefusee(pool, job.id, workerId, leaseToken, normalized, decisionFinale, detail, metrics)
      if (ecriture === 'ok') return { jobId: job.id, issue: 'failed', detail }
      return { jobId: job.id, issue: ecriture, detail: 'écriture refusée par le fencing' }
    }
    sortie = { ok: true, resultat: { ...normalized, verification: decisionFinale }, metrics: sortie.metrics }

    const ecriture = await ecrireResultat(pool, job.id, workerId, leaseToken, sortie, metrics)
    if (ecriture === 'ok') return { jobId: job.id, issue: 'succeeded' }
    return { jobId: job.id, issue: ecriture, detail: 'écriture refusée par le fencing' }
  } finally {
    clearInterval(minuteur)
  }
}

/** Vérifie que la simulation est toujours en DRAFT et que le job n'est pas annulé. */
async function verifierBrouillonEncours(pool: Pool, job: JobRow): Promise<'ok' | 'stale' | 'cancelled'> {
  const client = await pool.connect()
  try {
    const courant = await lireJob(client, job.id)
    if (!courant) return 'stale'
    if (courant.state === 'CANCELLED') return 'cancelled'
    if (courant.state !== 'RUNNING') return 'stale'
    const simulation = await lireSimulation(client, job.simulationId)
    if (!simulation) return 'stale'
    if (simulation.cycle !== 'DRAFT') return 'stale'
    return 'ok'
  } finally {
    client.release()
  }
}

/** Relit la photographie d'entrée persistée pour le job. */
async function lireEntreeCourante(pool: Pool, job: JobRow): Promise<{ payload: unknown } | undefined> {
  const client = await pool.connect()
  try {
    const simulation = await lireSimulation(client, job.simulationId)
    if (!simulation) return undefined
    const entree = await lireEntreeSimulation(client, simulation.inputId)
    if (!entree) return undefined
    return { payload: entree.payload }
  } finally {
    client.release()
  }
}

async function marquerEchec(pool: Pool, jobId: string, workerId: string, leaseToken: number, detail: string): Promise<void> {
  const client = await pool.connect()
  try {
    await echouerJob(client, jobId, workerId, leaseToken, detail)
  } finally {
    client.release()
  }
}

async function ecrireResultat(
  pool: Pool,
  jobId: string,
  workerId: string,
  leaseToken: number,
  sortie: Extract<SortieAdaptateur<ResultatIndustriel>, { ok: true }>,
  metrics: Record<string, unknown>,
): Promise<'ok' | 'stale' | 'cancelled'> {
  const started = performance.now()
  return enTransaction(pool, async client => {
    const issue = await persisterResultatJob(client, jobId, workerId, leaseToken, {
      solverStatus: sortie.resultat.status,
      payload: sortie.resultat,
      metrics,
    })
    metrics.persistenceMs = performance.now() - started
    await client.query('UPDATE simulation_result SET metrics = $2 WHERE job_id = $1', [jobId, JSON.stringify(metrics)])
    return issue
  })
}

async function ecrireVerificationRefusee(
  pool: Pool,
  jobId: string,
  workerId: string,
  leaseToken: number,
  resultatBrut: unknown,
  verification: SolutionVerification,
  detail: string,
  metrics: Record<string, unknown>,
): Promise<'ok' | 'stale' | 'cancelled'> {
  const payload = resultatBrut !== null && typeof resultatBrut === 'object' && !Array.isArray(resultatBrut)
    ? { ...resultatBrut as Record<string, unknown>, verification }
    : { resultatBrut, verification }
  const started = performance.now()
  return enTransaction(pool, async client => {
    const issue = await persisterVerificationRefuseeJob(client, jobId, workerId, leaseToken, {
      solverStatus: verification.solverStatus,
      payload,
      verification,
      detail,
      metrics,
    })
    metrics.persistenceMs = performance.now() - started
    await client.query('UPDATE simulation_result SET metrics = $2 WHERE job_id = $1', [jobId, JSON.stringify(metrics)])
    return issue
  })
}

/**
 * Détecte si une donnée pertinent a changé depuis la création du brouillon (SIM-01) :
 * compare l'empreinte courant de la photographie métier à celle figée à la création.
 * Si elle diffère, le brouillon passe à STALE et son job est annulé.
 */
export async function detecterChangementPertinent(
  pool: Pool,
  simulationId: string,
  payloadCourant: unknown,
): Promise<'inchangé' | 'stale'> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const simulation = await lireSimulation(client, simulationId)
    if (!simulation) {
      await client.query('ROLLBACK')
      return 'inchangé'
    }
    if (simulation.cycle !== 'DRAFT') {
      await client.query('ROLLBACK')
      return 'inchangé'
    }
    const entree = await lireEntreeSimulation(client, simulation.inputId)
    if (!entree) {
      await client.query('ROLLBACK')
      return 'inchangé'
    }
    const courante = entree.snapshotVersion === 2 ? lireSimulationInput(payloadCourant) : undefined
    const inchange = courante && entree.businessFingerprint
      ? empreinteMetierSimulation(courante) === entree.businessFingerprint &&
        (!entree.parametersFingerprint || empreinteParametresSimulation(courante) === entree.parametersFingerprint)
      : fingerprint(payloadCourant) === entree.fingerprint
    if (inchange) {
      await client.query('ROLLBACK')
      return 'inchangé'
    }
    // Donnée pertinente modifiée : le brouillon est périmé, son job annulé.
    await transitionSimulation(client, simulationId, 'STALE', ['DRAFT'])
    const job = await client.query<{ id: string }>(
      "SELECT id FROM job WHERE simulation_id = $1 AND state IN ('QUEUED','RUNNING')",
      [simulationId],
    )
    for (const row of job.rows) {
      await annulerJob(client, row.id)
    }
    await client.query('COMMIT')
    return 'stale'
  } catch (erreur) {
    await client.query('ROLLBACK')
    throw erreur
  } finally {
    client.release()
  }
}

/** Abandonne un brouillon sans aucune mutation des engagements (SIM-01). */
export async function abandonnerSimulation(pool: Pool, simulationId: string): Promise<boolean> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const ok = await transitionSimulation(client, simulationId, 'DISCARDED', ['DRAFT'])
    if (ok) {
      const jobs = await client.query<{ id: string }>(
        "SELECT id FROM job WHERE simulation_id = $1 AND state IN ('QUEUED','RUNNING')",
        [simulationId],
      )
      for (const row of jobs.rows) {
        await annulerJob(client, row.id)
      }
    }
    await client.query('COMMIT')
    return ok
  } catch (erreur) {
    await client.query('ROLLBACK')
    throw erreur
  } finally {
    client.release()
    }
}
