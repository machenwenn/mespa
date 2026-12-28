// SEL-01 et TX-01 sur PostgreSQL réel (MES-013) : prévisualisation et engagement
// transactionnel d'une sélection d'OF entiers issue d'une simulation.
// Ignoré si DATABASE_URL est absent (CI : job persistence avec service postgres).

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool, PoolClient } from 'pg'

import { fingerprint } from '@mespa/contracts'
import type { ContextePlanification, PlanOperation, PlageEffectif } from '@mespa/domain'
import {
  creerPool,
  creerSection,
  creerSite,
  creerRessource,
  creerGammePubliee,
  creerOF,
  libererOF,
  deplacerOperation,
  enTransaction,
  engagerVersionInitiale,
  lireSimulation,
  lireVersions,
} from '../src/index.js'
import {
  appliquerSimulation,
  previsualiserApplicationSimulation,
  type CommandeApplicationSimulation,
} from '../src/engagement.js'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)

const H = 3600
const HORIZON = 200 * H
const ORIGINE_MS = Date.UTC(2027, 0, 11, 7, 0, 0)

const instant = (secondes: number): Date => new Date(ORIGINE_MS + secondes * 1000)

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

beforeEach(async () => {
  if (!URL) return
  await pool.query('TRUNCATE simulation_input CASCADE')
  await pool.query('DELETE FROM plan_segment_active')
  await pool.query('DELETE FROM plan_change')
  await pool.query('DELETE FROM plan_segment')
  await pool.query('DELETE FROM manual_lock')
  await pool.query('DELETE FROM plan_version')
  await pool.query('DELETE FROM command_receipt')
  await pool.query('DELETE FROM outbox_message')
  // audit_event est un journal en ajout seul : pas de DELETE (trigger de protection).
})

afterAll(async () => {
  await pool?.end()
})

// ---------------------------------------------------------------------------
// Fabriques de données synthétiques.
// ---------------------------------------------------------------------------

async function operation(slotId: string, partiel: Partial<PlanOperation> = {}): Promise<PlanOperation> {
  const section = await pool.query<{ section_id: string; site_id: string }>(
    `SELECT r.section_id, sec.site_id FROM resource_slot sl
     JOIN resource r ON r.id = sl.resource_id JOIN section sec ON sec.id = r.section_id
     WHERE sl.id = $1`,
    [slotId],
  )
  const { section_id: sectionId, site_id: siteId } = section.rows[0]!
  const of = await creerOF(pool, sectionId, { quantity: 1, unit: 'piece' })
  const gamme = await creerGammePubliee(pool, {
    siteId,
    articleCode: `ARTICLE-${crypto.randomUUID()}`,
    unit: 'piece',
    revisionCode: 'REV-TEST',
    revisionVersion: 1,
    routingCode: 'GAMME-TEST',
    routingVersion: 1,
    steps: [{
      code: 'OP-TEST',
      position: 1,
      quantityReference: 1,
      quantityUnit: 'piece',
      rawTimeSeconds: H,
      rawTimeUnit: 'second',
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: false,
      pauseRule: 'AUCUNE',
      slotIds: [slotId],
      workforce: (partiel.workforce ?? []).map(besoin => ({
        poolId: besoin.poolId,
        setup: 0,
        startup: 0,
        run: besoin.count,
      })),
      predecessors: [],
    }],
  })
  const liberation = await libererOF(pool, of.id, {
    routingId: gamme.routingId,
    gammeRevision: 'REV-TEST',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  })
  return {
    id: liberation.operationIds[0]!,
    orderId: of.id,
    durationSeconds: H,
    interruptible: false,
    minDelaySeconds: 0,
    slotIds: [slotId],
    setupSeconds: 0,
    phaseDurations: { setup: 0, startup: 0, run: H, unallocated: 0 },
    workforce: [],
    workforcePhases: (partiel.workforce ?? []).map(besoin => ({
      poolId: besoin.poolId,
      setup: 0,
      startup: 0,
      run: besoin.count,
    })),
    started: false,
    urgent: false,
    createdSeconds: 0,
    ...partiel,
  }
}

function contexte(
  operations: PlanOperation[],
  slots: { id: string; windows?: { start: number; end: number }[] }[],
  pools: PlageEffectif[] = [],
): ContextePlanification {
  return {
    origineUtcMs: ORIGINE_MS,
    horizonSeconds: HORIZON,
    operations,
    slots: slots.map(s => ({ id: s.id, windows: s.windows ?? [{ start: 0, end: HORIZON }] })),
    workforcePools: pools,
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: 0,
  }
}

interface Monde {
  siteId: string
  sectionId: string
  resourceId: string
  slotId: string
  ordonnanceurId: string
  lecteurId: string
}

async function creerUtilisateur(client: PoolClient, role: string, portee: 'site' | 'section', refId: string): Promise<string> {
  const u = await client.query<{ id: string }>(
    `INSERT INTO mespa_user (email, display_name, password_hash)
     VALUES ($1, 'Utilisateur test', 'hash-fictif') RETURNING id`,
    [`u-${crypto.randomUUID()}@example.invalid`],
  )
  const userId = u.rows[0]!.id
  const s = await client.query<{ id: string }>(
    `INSERT INTO scope (kind, ref_id) VALUES ($1, $2)
     ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
    [portee, refId],
  )
  await client.query(
    'INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [userId, role, s.rows[0]!.id],
  )
  return userId
}

async function creerMonde(): Promise<Monde> {
  return enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
    const sectionId = await creerSection(client, site.id, 'ATELIER-1', 'Atelier pilote')
    const { resourceId, slotId } = await creerRessource(client, sectionId, 'M-01', 'broche')
    const ordonnanceurId = await creerUtilisateur(client, 'ordonnanceur', 'site', site.id)
    const lecteurId = await creerUtilisateur(client, 'lecteur', 'site', site.id)
    return { siteId: site.id, sectionId, resourceId, slotId, ordonnanceurId, lecteurId }
  })
}

/** Crée une simulation DRAFT avec un résultat factice persisté. */
async function creerSimulationAvecResultat(
  monde: Monde,
  chargeRule = 'CHG-02-rationnel-v1',
): Promise<{ simulationId: string; jobId: string }> {
  return enTransaction(pool, async client => {
    const entree = {
      schemaVersion: 1,
      snapshotVersion: 2,
      inputId: crypto.randomUUID(),
      correlationId: crypto.randomUUID(),
      referenceDate: new Date(ORIGINE_MS).toISOString(),
      timezone: 'Europe/Paris',
      horizonSeconds: HORIZON,
      sections: [],
      workOrders: [],
      operations: [],
      resources: [],
      calendars: [],
      workforcePools: [],
      locks: [],
      planVersions: [],
      parameters: { seed: 0, threads: 1, timeBudgetSeconds: 30, objective: { levels: [] }, hypotheses: [] },
      engine: { solver: 'test', model: 'v1', profile: 'defaut', chargeRule },
    }
    const fp = fingerprint(entree)
    const inputRow = await client.query<{ id: string }>(
      `INSERT INTO simulation_input (fingerprint, payload) VALUES ($1, $2)
       ON CONFLICT (fingerprint) DO UPDATE SET fingerprint = EXCLUDED.fingerprint
       RETURNING id`,
      [fp, JSON.stringify(entree)],
    )
    const sim = await client.query<{ id: string }>(
      `INSERT INTO simulation (section_id, author_id, input_id, label)
       VALUES ($1, $2, $3, 'Test') RETURNING id`,
      [monde.sectionId, monde.ordonnanceurId, inputRow.rows[0]!.id],
    )
    const simulationId = sim.rows[0]!.id
    const job = await client.query<{ id: string }>(
      `INSERT INTO job (simulation_id) VALUES ($1) RETURNING id`,
      [simulationId],
    )
    const jobId = job.rows[0]!.id
    await client.query(`UPDATE job SET state = 'SUCCEEDED', finished_at = now() WHERE id = $1`, [jobId])
    await client.query(
      `INSERT INTO simulation_result (job_id, simulation_id, solver_status, payload)
       VALUES ($1, $2, 'OPTIMAL', $3)`,
      [jobId, simulationId, JSON.stringify({ assignments: [], status: 'OPTIMAL' })],
    )
    return { simulationId, jobId }
  })
}

async function engagerInitial(
  monde: Monde,
  segments: { operationId: string; slotId: string; debut: number; fin: number }[],
  ctx: ContextePlanification,
): Promise<{ version: number }> {
  return engagerVersionInitiale(pool, {
    sectionId: monde.sectionId,
    acteurId: monde.ordonnanceurId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Plan initial du pilote',
    segments: segments.map(s => ({
      operationId: s.operationId,
      slotId: s.slotId,
      startAt: instant(s.debut),
      endAt: instant(s.fin),
    })),
    contexte: ctx,
  })
}

function commandeApplication(
  monde: Monde,
  simulationId: string,
  partiel: Partial<CommandeApplicationSimulation> & { contexte: ContextePlanification },
): CommandeApplicationSimulation {
  return {
    simulationId,
    acteurId: monde.ordonnanceurId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    workOrderIds: [],
    previewToken: '',
    motif: 'Application de la simulation validée',
    ...partiel,
  }
}

// ---------------------------------------------------------------------------
// SEL-01 : prévisualisation puis application d'une sélection d'OF entiers.
// ---------------------------------------------------------------------------

avecBase('SEL-01 · prévisualisation et application partielle', () => {
  it('prévisualise une sélection, délivre un jeton puis applique dans une transaction', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const opB = await operation(monde.slotId)
    const opC = await operation(monde.slotId)
    const ctx = contexte([opA, opB, opC], [{ id: monde.slotId }])

    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 10 * H, fin: 11 * H },
      { operationId: opB.id, slotId: monde.slotId, debut: 20 * H, fin: 21 * H },
      { operationId: opC.id, slotId: monde.slotId, debut: 30 * H, fin: 31 * H },
    ], ctx)

    const { simulationId } = await creerSimulationAvecResultat(monde)

    // La simulation propose de déplacer opA et opB ; opC n'est pas sélectionnée.
    const preview = await previsualiserApplicationSimulation(pool, {
      simulationId,
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      workOrderIds: [opA.orderId, opB.orderId],
      segmentsProposes: [
        { operationId: opA.id, slotId: monde.slotId, startAt: instant(50 * H), endAt: instant(51 * H) },
        { operationId: opB.id, slotId: monde.slotId, startAt: instant(60 * H), endAt: instant(61 * H) },
      ],
      contexte: ctx,
    })

    expect(preview.previewToken).toBeTruthy()
    expect(preview.planVersion).toBe(1)
    expect(preview.modifications).toBe(2)
    expect(preview.exclusions).toHaveLength(0)
    // opC conserve son segment d'origine dans le plan recomposé.
    const segC = preview.segments.find(s => s.operationId === opC.id)!
    expect(segC.startAt).toBe(instant(30 * H).toISOString())

    // Application avec le jeton : nouvelle version, cycle APPLIED, audit, outbox.
    const application = await appliquerSimulation(pool, commandeApplication(monde, simulationId, {
      workOrderIds: [opA.orderId, opB.orderId],
      previewToken: preview.previewToken,
      contexte: ctx,
    }))
    expect(application.version).toBe(2)
    expect(application.rejoue).toBe(false)
    expect(application.appliedWorkOrderIds).toEqual([opA.orderId, opB.orderId])

    // Le cycle de la simulation est passé à APPLIED.
    const sim = await enTransaction(pool, client => lireSimulation(client, simulationId))
    expect(sim!.cycle).toBe('APPLIED')

    // L'historique conserve les deux versions.
    const versions = await lireVersions(pool, monde.sectionId)
    expect(versions.map(v => v.version)).toEqual([1, 2])
    expect(versions[1]!.source).toBe('aps')

    // La projection active reflète le plan recomposé.
    const actifs = await pool.query(
      'SELECT operation_id, start_at FROM plan_segment_active WHERE section_id = $1 ORDER BY start_at',
      [monde.sectionId],
    )
    expect(actifs.rows).toHaveLength(3)
    const actifA = actifs.rows.find(r => r.operation_id === opA.id)!
    expect(actifA.start_at.getTime()).toBe(instant(50 * H).getTime())
    const actifC = actifs.rows.find(r => r.operation_id === opC.id)!
    expect(actifC.start_at.getTime()).toBe(instant(30 * H).getTime())

    // Rejeu de la même clé d'idempotence : résultat initial restitué.
    const cmd = commandeApplication(monde, simulationId, {
      workOrderIds: [opA.orderId, opB.orderId],
      previewToken: preview.previewToken,
      contexte: ctx,
    })
    // On rejoue avec la même clé que l'application initiale.
    const premiereCle = await pool.query(
      `SELECT key FROM command_receipt WHERE actor_id = $1 AND command = 'simulation.apply'`,
      [monde.ordonnanceurId],
    )
    const rejeu = await appliquerSimulation(pool, { ...cmd, cleIdempotence: premiereCle.rows[0]!.key })
    expect(rejeu.rejoue).toBe(true)
    expect(rejeu.version).toBe(2)
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(2)
  })

  it('refuse la prévisualisation si le plan recomposé est invalide (collision)', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const opB = await operation(monde.slotId)
    const ctx = contexte([opA, opB], [{ id: monde.slotId }])

    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 10 * H, fin: 11 * H },
      { operationId: opB.id, slotId: monde.slotId, debut: 20 * H, fin: 21 * H },
    ], ctx)

    const { simulationId } = await creerSimulationAvecResultat(monde)

    // B seul sur le créneau de A : A n'est pas sélectionnée, elle occupe toujours 10h-11h.
    await expect(
      previsualiserApplicationSimulation(pool, {
        simulationId,
        acteurId: monde.ordonnanceurId,
        correlationId: crypto.randomUUID(),
        workOrderIds: [opB.orderId],
        segmentsProposes: [
          { operationId: opB.id, slotId: monde.slotId, startAt: instant(10 * H), endAt: instant(11 * H) },
        ],
        contexte: ctx,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // Aucun jeton délivré.
    const jetons = await pool.query('SELECT COUNT(*)::int AS n FROM simulation_preview')
    expect(jetons.rows[0]!.n).toBe(0)
  })

  it('B suppose que A libère son créneau : B seul échoue, A et B ensemble réussissent', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const opB = await operation(monde.slotId)
    const ctx = contexte([opA, opB], [{ id: monde.slotId }])

    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 10 * H, fin: 11 * H },
    ], ctx)

    const { simulationId } = await creerSimulationAvecResultat(monde)

    // Proposition : opA déplacé à 50h, opB prend le créneau libéré (10h).
    const proposes = [
      { operationId: opA.id, slotId: monde.slotId, startAt: instant(50 * H), endAt: instant(51 * H) },
      { operationId: opB.id, slotId: monde.slotId, startAt: instant(10 * H), endAt: instant(11 * H) },
    ]

    // B seul : collision avec opA toujours présent à 10h.
    await expect(
      previsualiserApplicationSimulation(pool, {
        simulationId,
        acteurId: monde.ordonnanceurId,
        correlationId: crypto.randomUUID(),
        workOrderIds: [opB.orderId],
        segmentsProposes: proposes,
        contexte: ctx,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // A et B ensemble : faisable.
    const preview = await previsualiserApplicationSimulation(pool, {
      simulationId,
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      workOrderIds: [opA.orderId, opB.orderId],
      segmentsProposes: proposes,
      contexte: ctx,
    })
    expect(preview.modifications).toBe(2)

    const application = await appliquerSimulation(pool, commandeApplication(monde, simulationId, {
      workOrderIds: [opA.orderId, opB.orderId],
      previewToken: preview.previewToken,
      contexte: ctx,
    }))
    expect(application.version).toBe(2)
  })

  it('refuse une application avec une sélection différente de celle prévisualisée', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const opB = await operation(monde.slotId)
    const ctx = contexte([opA, opB], [{ id: monde.slotId }])

    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 10 * H, fin: 11 * H },
      { operationId: opB.id, slotId: monde.slotId, debut: 20 * H, fin: 21 * H },
    ], ctx)

    const { simulationId } = await creerSimulationAvecResultat(monde)

    const preview = await previsualiserApplicationSimulation(pool, {
      simulationId,
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      workOrderIds: [opA.orderId],
      segmentsProposes: [
        { operationId: opA.id, slotId: monde.slotId, startAt: instant(50 * H), endAt: instant(51 * H) },
      ],
      contexte: ctx,
    })

    // Application avec une sélection différente (opA.orderId + opB.orderId au lieu de opA.orderId seul).
    await expect(
      appliquerSimulation(pool, commandeApplication(monde, simulationId, {
        workOrderIds: [opA.orderId, opB.orderId],
        previewToken: preview.previewToken,
        contexte: ctx,
      })),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // Aucune mutation.
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(1)
  })

  it('refuse une application sur une version périmée (412 VERSION_STALE)', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const opB = await operation(monde.slotId)
    const ctx = contexte([opA, opB], [{ id: monde.slotId }])

    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 10 * H, fin: 11 * H },
      { operationId: opB.id, slotId: monde.slotId, debut: 20 * H, fin: 21 * H },
    ], ctx)

    const { simulationId } = await creerSimulationAvecResultat(monde)

    const preview = await previsualiserApplicationSimulation(pool, {
      simulationId,
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      workOrderIds: [opA.orderId],
      segmentsProposes: [
        { operationId: opA.id, slotId: monde.slotId, startAt: instant(50 * H), endAt: instant(51 * H) },
      ],
      contexte: ctx,
    })

    // Un autre engagement modifie la version entre la prévisualisation et l'application.
    await deplacerOperation(pool, {
      sectionId: monde.sectionId,
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      motif: 'Déplacement concurrent',
      operationId: opB.id,
      nouveauDebut: instant(25 * H),
      versionAttendue: 1,
      contexte: ctx,
    })

    // L'application avec le jeton périmé est refusée (VERSION_STALE).
    await expect(
      appliquerSimulation(pool, commandeApplication(monde, simulationId, {
        workOrderIds: [opA.orderId],
        previewToken: preview.previewToken,
        contexte: ctx,
      })),
    ).rejects.toMatchObject({ code: 'VERSION_STALE' })

    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(2)
  })

  it('refuse les droits insuffisants (lecteur sans aps.apply)', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const ctx = contexte([opA], [{ id: monde.slotId }])

    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 10 * H, fin: 11 * H },
    ], ctx)

    const { simulationId } = await creerSimulationAvecResultat(monde)

    // Le lecteur ne peut même pas prévisualiser (aps.read refusé).
    await expect(
      previsualiserApplicationSimulation(pool, {
        simulationId,
        acteurId: monde.lecteurId,
        correlationId: crypto.randomUUID(),
        workOrderIds: [opA.orderId],
        segmentsProposes: [
          { operationId: opA.id, slotId: monde.slotId, startAt: instant(50 * H), endAt: instant(51 * H) },
        ],
        contexte: ctx,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})

// ---------------------------------------------------------------------------
// TX-01 : concurrence sur l'application de simulation.
// ---------------------------------------------------------------------------

avecBase('TX-01 · concurrence sur application de simulation', () => {
  it('deux applications concurrentes du même jeton : une seule réussit', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const ctx = contexte([opA], [{ id: monde.slotId }])

    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 10 * H, fin: 11 * H },
    ], ctx)

    const { simulationId } = await creerSimulationAvecResultat(monde)

    const preview = await previsualiserApplicationSimulation(pool, {
      simulationId,
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      workOrderIds: [opA.orderId],
      segmentsProposes: [
        { operationId: opA.id, slotId: monde.slotId, startAt: instant(50 * H), endAt: instant(51 * H) },
      ],
      contexte: ctx,
    })

    // Deux applications concurrentes avec des clés d'idempotence différentes.
    const cmd1 = commandeApplication(monde, simulationId, {
      workOrderIds: [opA.orderId],
      previewToken: preview.previewToken,
      contexte: ctx,
    })
    const cmd2 = commandeApplication(monde, simulationId, {
      workOrderIds: [opA.orderId],
      previewToken: preview.previewToken,
      contexte: ctx,
    })

    const [r1, r2] = await Promise.allSettled([
      appliquerSimulation(pool, cmd1),
      appliquerSimulation(pool, cmd2),
    ])

    const succes = [r1, r2].filter(r => r.status === 'fulfilled')
    const echecs = [r1, r2].filter(r => r.status === 'rejected')
    expect(succes).toHaveLength(1)
    expect(echecs).toHaveLength(1)

    // Une seule nouvelle version créée.
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(2)

    // Le jeton est consommé.
    const jeton = await pool.query('SELECT consumed_at FROM simulation_preview WHERE token = $1', [preview.previewToken])
    expect(jeton.rows[0]!.consumed_at).not.toBeNull()
  })

  it('un second jeton sur la même simulation après application est refusé (cycle APPLIED)', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const ctx = contexte([opA], [{ id: monde.slotId }])

    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 10 * H, fin: 11 * H },
    ], ctx)

    const { simulationId } = await creerSimulationAvecResultat(monde)

    const preview = await previsualiserApplicationSimulation(pool, {
      simulationId,
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      workOrderIds: [opA.orderId],
      segmentsProposes: [
        { operationId: opA.id, slotId: monde.slotId, startAt: instant(50 * H), endAt: instant(51 * H) },
      ],
      contexte: ctx,
    })

    await appliquerSimulation(pool, commandeApplication(monde, simulationId, {
      workOrderIds: [opA.orderId],
      previewToken: preview.previewToken,
      contexte: ctx,
    }))

    // Nouvelle prévisualisation sur la simulation déjà APPLIED : refusée.
    await expect(
      previsualiserApplicationSimulation(pool, {
        simulationId,
        acteurId: monde.ordonnanceurId,
        correlationId: crypto.randomUUID(),
        workOrderIds: [opA.orderId],
        segmentsProposes: [
          { operationId: opA.id, slotId: monde.slotId, startAt: instant(60 * H), endAt: instant(61 * H) },
        ],
        contexte: ctx,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })
})

avecBase('CHG-02 · engagement refusé si la règle de charge est dépassée', () => {
  it('ne délivre aucun jeton et ne modifie aucune version pour une ancienne règle', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const ctx = contexte([opA], [{ id: monde.slotId }])
    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 10 * H, fin: 11 * H },
    ], ctx)
    const { simulationId } = await creerSimulationAvecResultat(monde, 'CHG-01')

    await expect(previsualiserApplicationSimulation(pool, {
      simulationId,
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      workOrderIds: [opA.orderId],
      segmentsProposes: [
        { operationId: opA.id, slotId: monde.slotId, startAt: instant(50 * H), endAt: instant(51 * H) },
      ],
      contexte: ctx,
    })).rejects.toMatchObject({ code: 'VERSION_STALE' })

    expect(await pool.query('SELECT COUNT(*)::int AS n FROM simulation_preview')).toMatchObject({ rows: [{ n: 0 }] })
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(1)
  })
})
