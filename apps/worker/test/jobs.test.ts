// JOB-01 et SIM-01 sur PostgreSQL réel (MES-012).
// Ignoré si DATABASE_URL est absent (CI : job dédié avec service postgres).
//
// JOB-01 : arrêter le worker avant puis après persistance, reprendre le bail,
//          refuser une écriture tardive, conserver un seul résultat, tester l'annulation.
// SIM-01 : deux brouillons simultanés, changement d'une donnée pertinente dans la
//          même seconde, rejet du brouillon touché, abandon de l'autre sans mutation.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool } from 'pg'

import {
  DEFAULT_OBJECTIVE_LEVELS,
  DEFAULT_PRIORITY_CRITERIA,
  empreinteMetierSimulation,
  empreinteParametresSimulation,
  empreinteStockageSimulation,
  validerSimulationInputCourante,
  type SimulationInput,
} from '@mespa/contracts'
import {
  acquerirBailJob,
  annulerJob,
  creerJob,
  creerPool,
  creerPoolEffectif,
  creerSection,
  creerSimulation,
  creerSite,
  enTransaction,
  enregistrerEntreeSimulation,
  lireJob,
  lireResultatSimulation,
  lireSimulation,
  persisterResultatJob,
  renouvelerBailJob,
} from '@mespa/persistence'

import { abandonnerSimulation, detecterChangementPertinent, traiterProchainJob } from '../src/jobs.js'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

beforeEach(async () => {
  if (!URL) return
  // Isolation des tests : purge des jobs et simulations résiduels des exécutions précédentes.
  // Ordre respecting les clés étrangères (preview et applied_order référencent simulation).
  await pool.query('TRUNCATE simulation_input CASCADE')
})

afterAll(async () => {
  await pool?.end()
})

async function creerSectionTest(): Promise<string> {
  return enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
    return creerSection(client, site.id, 'ATELIER-1', 'Atelier pilote')
  })
}

/** Photographie d'entrée minimale et valide pour les tests. */
function entreeSimulation(sectionId: string, suffixe = ''): SimulationInput {
  const ref = `2027-01-11T08:00:00+01:00`
  const workOrderId = crypto.randomUUID()
  const slotId = crypto.randomUUID()
  return {
    schemaVersion: 1,
    snapshotVersion: 2,
    inputId: crypto.randomUUID(),
    correlationId: crypto.randomUUID(),
    referenceDate: ref,
    timezone: 'Europe/Paris',
    horizonSeconds: 28_800,
    sourceRevision: { planVersion: 0, planVersionId: null },
    activeSegments: [],
    externalCommitments: [],
    externalBounds: [],
    setupRules: [],
    diagnostics: [],
    scenarioDiff: { baseBusinessFingerprint: '0'.repeat(64), changes: [] },
    sections: [
      {
        id: sectionId,
        code: 'ATELIER-1',
        profileId: crypto.randomUUID(),
        profileVersion: 1,
        priorities: DEFAULT_PRIORITY_CRITERIA.map(criterion => ({ ...criterion })),
        zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
      },
    ],
    workOrders: [
      {
        id: workOrderId,
        sectionId,
        state: 'RELEASED',
        quantity: 10,
        unit: 'piece',
        createdAt: ref,
        selected: true,
        snapshotId: crypto.randomUUID(),
        routingId: crypto.randomUUID(),
        routingVersion: 1,
        releasedAt: ref,
      },
    ],
    operations: [
      {
        id: crypto.randomUUID(),
        orderId: workOrderId,
        label: `Op ${suffixe}`,
        phaseDurations: { setup: 0, startup: 0, run: 3600 },
        quantityReference: 10,
        quantityReferenceUnit: 'piece',
        rawTimeSeconds: 3600,
        efficiencyRatio: 1,
        interruptible: false,
        earliestStart: ref,
        eligibleSlotIds: [slotId],
        workforceNeeds: [],
        started: false,
        predecessors: [],
        minDelaySeconds: 0,
      },
    ],
    resources: [
      {
        id: crypto.randomUUID(),
        sectionId,
        code: 'M-01',
        slots: [{
          id: slotId,
          label: 'broche',
          windows: [{ from: ref, to: '2027-04-11T08:00:00+01:00' }],
        }],
      },
    ],
    calendars: [],
    workforcePools: [],
    locks: [],
    planVersions: [],
    parameters: {
      seed: 0,
      threads: 1,
      timeBudgetSeconds: 30,
      objective: { levels: DEFAULT_OBJECTIVE_LEVELS.map(level => ({ ...level })) },
      hypotheses: [],
    },
    engine: { solver: 'cpsat', model: 'v1', profile: 'defaut', chargeRule: 'CHG-02-rationnel-v1' },
  }
}

async function creerSimulationFixture(
  pool: Pool,
  input: { sectionId: string; authorId?: string; payload: unknown; label?: string; parentSimulationId?: string; valider?: boolean },
) {
  const photographie = input.valider === false
    ? input.payload as SimulationInput
    : validerSimulationInputCourante(input.payload)
  return enTransaction(pool, async client => {
    const entree = await enregistrerEntreeSimulation(
      client,
      empreinteStockageSimulation(photographie),
      photographie,
      {
        inputId: photographie.inputId,
        snapshotVersion: 2,
        businessFingerprint: empreinteMetierSimulation(photographie),
        parametersFingerprint: empreinteParametresSimulation(photographie),
        scenarioDiff: photographie.scenarioDiff,
      },
    )
    const simulation = await creerSimulation(client, {
      sectionId: input.sectionId,
      authorId: input.authorId,
      inputId: entree.id,
      label: input.label,
      parentSimulationId: input.parentSimulationId,
    })
    const job = await creerJob(client, simulation.id)
    return { simulation, job, fingerprint: entree.fingerprint }
  })
}

async function soumettreSimulation(
  pool: Pool,
  input: { sectionId: string; authorId?: string; payload: unknown; label?: string; parentSimulationId?: string; valider?: boolean },
) {
  const { simulation, job, fingerprint } = await creerSimulationFixture(pool, input)
  return { simulationId: simulation.id, jobId: job.id, fingerprint }
}

// ---------------------------------------------------------------------------
// JOB-01 · bail, reprise sur incident, fencing, annulation
// ---------------------------------------------------------------------------

avecBase('JOB-01 · bail persistant, reprise et fencing', () => {
  it('acquiert un bail, le renouvelle et refuse une écriture tardive après reprise par un autre worker', async () => {
    const sectionId = await creerSectionTest()
    const entree = entreeSimulation(sectionId, 'A')
    const { job } = await creerSimulationFixture(pool, {
      sectionId,
      payload: entree,
    })

    // Worker 1 acquiert le bail.
    const bail1 = await enTransaction(pool, client => acquerirBailJob(client, 'worker-1', 30))
    expect(bail1).toBeDefined()
    expect(bail1!.job.id).toBe(job.id)
    expect(bail1!.job.state).toBe('RUNNING')
    const jeton1 = bail1!.leaseToken

    // Le renouvellement fonctionne pour le titulaire.
    const renouvele = await enTransaction(pool, client =>
      renouvelerBailJob(client, job.id, 'worker-1', jeton1, 30),
    )
    expect(renouvele).toBe(true)

    // Un autre worker ne peut pas renouveler avec le mauvais jeton.
    const renouvele2 = await enTransaction(pool, client =>
      renouvelerBailJob(client, job.id, 'worker-2', jeton1, 30),
    )
    expect(renouvele2).toBe(false)

    // Simulation d'un crash : le bail expire. On force l'expiration en passant le bail dans le passé.
    await pool.query('UPDATE job SET lease_expires_at = now() - interval \'1 second\' WHERE id = $1', [job.id])

    // Worker 2 reprend le bail expiré avec un jeton supérieur.
    const bail2 = await enTransaction(pool, client => acquerirBailJob(client, 'worker-2', 30))
    expect(bail2).toBeDefined()
    expect(bail2!.job.id).toBe(job.id)
    expect(bail2!.leaseToken).toBeGreaterThan(jeton1)
    const jeton2 = bail2!.leaseToken

    // Écriture tardive du worker 1 (ancien titulaire) : refusée par le fencing.
    const tardive = await enTransaction(pool, client =>
      persisterResultatJob(client, job.id, 'worker-1', jeton1, {
        solverStatus: 'OPTIMAL',
        payload: { fake: 'tardif' },
      }),
    )
    expect(tardive).toBe('stale')

    // Écriture du worker 2 (titulaire actuel) : acceptée, un seul résultat conserved.
    const actuelle = await enTransaction(pool, client =>
      persisterResultatJob(client, job.id, 'worker-2', jeton2, {
        solverStatus: 'OPTIMAL',
        payload: { assignments: [], status: 'OPTIMAL' },
      }),
    )
    expect(actuelle).toBe('ok')

    // Un seul résultat en base.
    const resultat = await enTransaction(pool, client => lireResultatSimulation(client, bail2!.job.simulationId))
    expect(resultat).toBeDefined()
    expect(resultat!.solverStatus).toBe('OPTIMAL')

    // Le job est SUCCEEDED, plus aucun bail actif.
    const jobFinal = await enTransaction(pool, client => lireJob(client, job.id))
    expect(jobFinal!.state).toBe('SUCCEEDED')
    expect(jobFinal!.leaseWorkerId).toBeNull()

    // Une deuxième écriture (même le titulaire) est refusée : le job n'est plus RUNNING.
    const double = await enTransaction(pool, client =>
      persisterResultatJob(client, job.id, 'worker-2', jeton2, {
        solverStatus: 'FEASIBLE',
        payload: { fake: 'double' },
      }),
    )
    expect(double).toBe('stale')
  })

  it('annule un job RUNNING : le titulaire refuse ensuite toute écriture', async () => {
    const sectionId = await creerSectionTest()
    const entree = entreeSimulation(sectionId, 'B')
    const { job } = await creerSimulationFixture(pool, {
      sectionId,
      payload: entree,
    })

    const bail = await enTransaction(pool, client => acquerirBailJob(client, 'worker-1', 30))
    expect(bail).toBeDefined()

    // Annulation pendant le calcul.
    const annule = await enTransaction(pool, client => annulerJob(client, job.id))
    expect(annule).toBe(true)

    // Le worker titulaire tente d'écrire : refusé car annulé.
    const ecriture = await enTransaction(pool, client =>
      persisterResultatJob(client, job.id, 'worker-1', bail!.leaseToken, {
        solverStatus: 'OPTIMAL',
        payload: {},
      }),
    )
    expect(ecriture).toBe('cancelled')

    const jobFinal = await enTransaction(pool, client => lireJob(client, job.id))
    expect(jobFinal!.state).toBe('CANCELLED')

    // Aucun résultat persisté.
    const resultat = await enTransaction(pool, client => lireResultatSimulation(client, job.simulationId))
    expect(resultat).toBeUndefined()
  })

  it('ne conserve qu’un seul résultat même si deux workers tentative d’écrire', async () => {
    const sectionId = await creerSectionTest()
    const entree = entreeSimulation(sectionId, 'C')
    const { job } = await creerSimulationFixture(pool, {
      sectionId,
      payload: entree,
    })

    const bail = await enTransaction(pool, client => acquerirBailJob(client, 'worker-1', 30))
    expect(bail).toBeDefined()

    // Deux écritures concurrentes du même titulaire : une seule passe (contrainte UNIQUE sur job_id).
    const [r1, r2] = await Promise.all([
      enTransaction(pool, client =>
        persisterResultatJob(client, job.id, 'worker-1', bail!.leaseToken, {
          solverStatus: 'OPTIMAL',
          payload: { tentative: 1 },
        }),
      ),
      enTransaction(pool, client =>
        persisterResultatJob(client, job.id, 'worker-1', bail!.leaseToken, {
          solverStatus: 'OPTIMAL',
          payload: { tentative: 2 },
        }),
      ),
    ])

    // Au moins une réussit, et il n'y a qu'un seul résultat en base.
    expect([r1, r2].filter(r => r === 'ok').length).toBeGreaterThanOrEqual(1)
    const count = await pool.query('SELECT COUNT(*)::int AS n FROM simulation_result WHERE job_id = $1', [job.id])
    expect(count.rows[0]!.n).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// SIM-01 · brouillons simultanés, détection de changement, abandon sans mutation
// ---------------------------------------------------------------------------

avecBase('SIM-01 · deux brouillons, changement pertinent et abandon', () => {
  it('détecte un changement de donnée pertinente et passe le brouillon à STALE', async () => {
    const sectionId = await creerSectionTest()
    const entree = entreeSimulation(sectionId, 'S1')

    const { simulationId, jobId, fingerprint: fp } = await soumettreSimulation(pool, {
      sectionId,
      payload: entree,
      label: 'Brouillon S1',
    })
    expect(fp).toBe(empreinteStockageSimulation(validerSimulationInputCourante(entree)))

    // Même empreinte : pas de changement.
    const inchangé = await detecterChangementPertinent(pool, simulationId, entree)
    expect(inchangé).toBe('inchangé')

    // Modification d'une donnée pertinente (durée de l'opération) dans la même seconde.
    const entreeModifiee = JSON.parse(JSON.stringify(entree)) as ReturnType<typeof entreeSimulation>
    entreeModifiee.operations[0]!.phaseDurations.run = 7200

    const change = await detecterChangementPertinent(pool, simulationId, entreeModifiee)
    expect(change).toBe('stale')

    // Le brouillon est STALE et son job annulé.
    const simulation = await enTransaction(pool, client => lireSimulation(client, simulationId))
    expect(simulation!.cycle).toBe('STALE')
    const job = await enTransaction(pool, client => lireJob(client, jobId))
    expect(job!.state).toBe('CANCELLED')
  })

  it('deux brouillons simultanés : seule la donnée touchée invalide son brouillon, l’autre est abandonné sans mutation', async () => {
    const sectionId = await creerSectionTest()
    const entreeA = entreeSimulation(sectionId, 'A')
    const entreeB = entreeSimulation(sectionId, 'B')

    const brouillonA = await soumettreSimulation(pool, { sectionId, payload: entreeA, label: 'Brouillon A' })
    const brouillonB = await soumettreSimulation(pool, { sectionId, payload: entreeB, label: 'Brouillon B' })

    // Les deux brouillons sont DRAFT.
    const simA = await enTransaction(pool, client => lireSimulation(client, brouillonA.simulationId))
    const simB = await enTransaction(pool, client => lireSimulation(client, brouillonB.simulationId))
    expect(simA!.cycle).toBe('DRAFT')
    expect(simB!.cycle).toBe('DRAFT')

    // Modification d'une donnée pertinente pour A uniquement (même seconde).
    const entreeAModifiee = JSON.parse(JSON.stringify(entreeA)) as ReturnType<typeof entreeSimulation>
    entreeAModifiee.operations[0]!.phaseDurations.run = 1800

    const detectA = await detecterChangementPertinent(pool, brouillonA.simulationId, entreeAModifiee)
    expect(detectA).toBe('stale')

    // B n'est pas touché : toujours DRAFT.
    const simB2 = await enTransaction(pool, client => lireSimulation(client, brouillonB.simulationId))
    expect(simB2!.cycle).toBe('DRAFT')

    // Abandon de B sans mutation : DISCARDED, job annulé, aucun résultat.
    const abandonne = await abandonnerSimulation(pool, brouillonB.simulationId)
    expect(abandonne).toBe(true)

    const simB3 = await enTransaction(pool, client => lireSimulation(client, brouillonB.simulationId))
    expect(simB3!.cycle).toBe('DISCARDED')

    const jobB = await enTransaction(pool, client => lireJob(client, brouillonB.jobId))
    expect(jobB!.state).toBe('CANCELLED')

    const resultatB = await enTransaction(pool, client => lireResultatSimulation(client, brouillonB.simulationId))
    expect(resultatB).toBeUndefined()

    // A est STALE, B est DISCARDED : aucun engagement modifié (aucune table de plan touchée).
    const simA2 = await enTransaction(pool, client => lireSimulation(client, brouillonA.simulationId))
    expect(simA2!.cycle).toBe('STALE')
  })

  it('abandonner un brouillon déjà STALE ou DISCARDED est refusé', async () => {
    const sectionId = await creerSectionTest()
    const entree = entreeSimulation(sectionId, 'C')
    const { simulationId } = await soumettreSimulation(pool, { sectionId, payload: entree })

    // Première abandon : ok.
    expect(await abandonnerSimulation(pool, simulationId)).toBe(true)
    // Seconde abandon : refusé (plus en DRAFT).
    expect(await abandonnerSimulation(pool, simulationId)).toBe(false)
  })
})

avecBase('CHG-02 · worker persistant et solveur réel', () => {
  it('persiste un segment de 36 000 s pour 100 pièces à 3 600 s pour dix', async () => {
    const sectionId = await creerSectionTest()
    const entree = entreeSimulation(sectionId, 'CHG-02')
    entree.horizonSeconds = 100_000
    entree.workOrders[0]!.quantity = 100
    const { simulationId, jobId } = await soumettreSimulation(pool, { sectionId, payload: entree })

    const issue = await traiterProchainJob(pool, 'worker-chg-02', {
      budgetSeconds: 5,
      pythonPath: process.env.MESPA_PYTHON,
    })
    expect(issue).toEqual({ jobId, issue: 'succeeded' })

    const resultat = await enTransaction(pool, client => lireResultatSimulation(client, simulationId))
    const payload = resultat?.payload as { segments: { operationId: string; slotId: string; start: number; end: number }[] }
    expect(payload.segments).toHaveLength(1)
    expect(payload.segments[0]!.end - payload.segments[0]!.start).toBe(36_000)
    expect(payload.segments[0]!.slotId).toBe(entree.resources[0]!.slots[0]!.id)
    const job = await enTransaction(pool, client => lireJob(client, jobId))
    expect(job?.state).toBe('SUCCEEDED')
  })

  it('échoue avec un code stable et sans résultat quand la référence est nulle', async () => {
    const sectionId = await creerSectionTest()
    const entree = entreeSimulation(sectionId, 'CHG-02-INVALIDE')
    entree.operations[0]!.quantityReference = 0
    const { simulationId, jobId } = await soumettreSimulation(pool, { sectionId, payload: entree, valider: false })

    const issue = await traiterProchainJob(pool, 'worker-chg-02-invalide', {
      pythonPath: process.env.MESPA_PYTHON,
    })
    expect(issue).toEqual({ jobId, issue: 'failed', detail: 'quantity-reference-not-positive' })

    const job = await enTransaction(pool, client => lireJob(client, jobId))
    expect(job?.state).toBe('FAILED')
    expect(job?.lastError).toContain('quantity-reference-not-positive')
    const resultat = await enTransaction(pool, client => lireResultatSimulation(client, simulationId))
    expect(resultat).toBeUndefined()
  })
})

avecBase('HUM-02 · worker persistant et solveur réel', () => {
  it('place deux tâches puis la troisième avec deux personnes et persiste les explications', async () => {
    const sectionId = await creerSectionTest()
    const poolId = await enTransaction(pool, client => creerPoolEffectif(client, sectionId, 'EQUIPE-HUM-02'))
    const entree = entreeSimulation(sectionId, 'HUM-02')
    const reference = entree.referenceDate
    const fin = '2027-01-11T12:00:00+01:00'
    entree.horizonSeconds = 4 * 3600
    entree.operations = Array.from({ length: 3 }, (_, index) => ({
      ...entree.operations[0]!,
      id: crypto.randomUUID(),
      label: `Tâche HUM-02 ${index + 1}`,
      eligibleSlotIds: [crypto.randomUUID()],
      workforceNeeds: [{ poolId, setup: 0, startup: 0, run: 1 }],
    }))
    entree.resources = entree.operations.map((operation, index) => ({
      id: crypto.randomUUID(),
      sectionId,
      code: `M-HUM-${index + 1}`,
      slots: [{
        id: operation.eligibleSlotIds[0]!,
        label: `Slot HUM ${index + 1}`,
        windows: [{ from: reference, to: fin }],
      }],
    }))
    entree.workforcePools = [{
      id: poolId,
      sectionId,
      code: 'EQUIPE-HUM-02',
      windows: [{ from: reference, to: fin, headcount: 2 }],
    }]
    const { simulationId, jobId } = await soumettreSimulation(pool, { sectionId, payload: entree })

    const issue = await traiterProchainJob(pool, 'worker-hum-02', {
      budgetSeconds: 10,
      pythonPath: process.env.MESPA_PYTHON,
    })
    expect(issue).toEqual({ jobId, issue: 'succeeded' })
    const resultat = await enTransaction(pool, client => lireResultatSimulation(client, simulationId))
    const payload = resultat?.payload as {
      status: string
      complete: boolean
      unsupportedConstraints: string[]
      segments: { start: number; end: number; phases: { run: number } }[]
      workforce: { poolId: string; peak: number; intervals: { start: number; end: number; demand: number; available: number | null; deficit: number | null }[] }[]
    }
    expect(payload.status).toBe('OPTIMAL')
    expect(payload.complete).toBe(true)
    expect(payload.unsupportedConstraints).toEqual([])
    expect(payload.segments.map(segment => segment.start).sort((a, b) => a - b)).toEqual([0, 0, 3600])
    expect(payload.segments.every(segment => segment.end - segment.start === 3600 && segment.phases.run === 3600)).toBe(true)
    expect(payload.workforce).toHaveLength(1)
    expect(payload.workforce[0]).toMatchObject({ poolId, peak: 2 })
    expect(payload.workforce[0]!.intervals).toEqual([
      { start: 0, end: 3600, demand: 2, committed: 0, available: 2, deficit: 0, binding: true },
      { start: 3600, end: 7200, demand: 1, committed: 0, available: 2, deficit: 0, binding: false },
    ])
  })
})
