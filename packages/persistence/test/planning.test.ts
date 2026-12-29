// GNT-01, TX-01 et HIS-01 sur PostgreSQL réel (MES-011) : déplacement manuel,
// verrous, versionnage, audit, outbox, idempotence et concurrence.
// Ignoré si DATABASE_URL est absent (CI : job persistence avec service postgres).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool, PoolClient } from 'pg'

import type { ContextePlanification, PlanOperation, PlageEffectif } from '@mespa/domain'
import { creerPool, enTransaction } from '../src/db.js'
import { creerCalendrier, creerPoolEffectif, creerRessource, creerSection, creerSite } from '../src/referentiels.js'
import { creerGammePubliee } from '../src/gammes.js'
import { creerOF, libererOF } from '../src/of.js'
import {
  deplacerOperation,
  engagerVersionInitiale,
  ErreurCommandePlanning,
  lireEvenementsNonPublies,
  lireVerrous,
  lireVersions,
  marquerEvenementsPublies,
  poserVerrou,
  previsualiserRestaurationVersion,
  retirerVerrou,
  type CommandeDeplacement,
} from '../src/planning.js'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)

const H = 3600
const HORIZON = 200 * H
// Origine stable : 2027-01-11T08:00:00+01:00 (Europe/Paris).
const ORIGINE_MS = Date.UTC(2027, 0, 11, 7, 0, 0)

const instant = (secondes: number): Date => new Date(ORIGINE_MS + secondes * 1000)

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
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

/** Calendrier assigné à la ressource du monde, avec exceptions datées éventuelles. */
async function creerCalendrierAssigne(
  monde: Monde,
  exceptions: { kind: 'closure' | 'maintenance'; debut: Date; fin: Date; label: string }[],
): Promise<string> {
  return enTransaction(pool, async client => {
    const calendarId = await creerCalendrier(client, monde.siteId, 'Calendrier test', [])
    const cycle = await client.query<{ id: string }>(
      `INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, 'cycle') RETURNING id`,
      [calendarId],
    )
    await client.query(
      `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [calendarId, monde.resourceId, cycle.rows[0]!.id, instant(-H), instant(HORIZON + H)],
    )
    for (const e of exceptions) {
      await client.query(
        `INSERT INTO calendar_exception (calendar_id, kind, start_at, end_at, label)
         VALUES ($1, $2, $3, $4, $5)`,
        [calendarId, e.kind, e.debut, e.fin, e.label],
      )
    }
    return calendarId
  })
}

function commandeDeplacement(monde: Monde, partiel: Partial<CommandeDeplacement> & { contexte: ContextePlanification }): CommandeDeplacement {
  return {
    sectionId: monde.sectionId,
    acteurId: monde.ordonnanceurId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: 'Créneau confirmé avec l’atelier',
    versionAttendue: 1,
    operationId: '',
    nouveauDebut: instant(0),
    ...partiel,
  }
}

async function engagerInitial(
  monde: Monde,
  segments: { operationId: string; slotId: string; debut: number; fin: number }[],
  ctx: ContextePlanification,
  motif = 'Plan initial du pilote',
): Promise<{ version: number }> {
  return engagerVersionInitiale(pool, {
    sectionId: monde.sectionId,
    acteurId: monde.ordonnanceurId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif,
    segments: segments.map(s => ({
      operationId: s.operationId,
      slotId: s.slotId,
      startAt: instant(s.debut),
      endAt: instant(s.fin),
    })),
    contexte: ctx,
  })
}

// ---------------------------------------------------------------------------
// GNT-01 : déplacement manuel persisté, versionné, audité, idempotent.
// ---------------------------------------------------------------------------

avecBase('GNT-01 · déplacement manuel persistant', () => {
  it('déplace une opération, crée une version, audite, émet dans l.outbox et rejoue à l.identique', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const opB = await operation(monde.slotId)
    const ctx = contexte([opA, opB], [{ id: monde.slotId }])

    const init = await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H },
      { operationId: opB.id, slotId: monde.slotId, debut: 90 * H, fin: 91 * H },
    ], ctx)
    expect(init.version).toBe(1)

    const cmd = commandeDeplacement(monde, {
      operationId: opA.id,
      nouveauDebut: instant(85 * H),
      versionAttendue: 1,
      contexte: ctx,
    })
    const deplacement = await deplacerOperation(pool, cmd)
    expect(deplacement.version).toBe(2)
    expect(deplacement.rejoue).toBe(false)
    // Translation stricte : même durée, même slot, seul le début change.
    const segA = deplacement.segments.find(s => s.operationId === opA.id)!
    expect(segA.startAt).toBe(instant(85 * H).toISOString())
    expect(segA.endAt).toBe(instant(86 * H).toISOString())
    expect(segA.slotId).toBe(monde.slotId)
    const segB = deplacement.segments.find(s => s.operationId === opB.id)!
    expect(segB.startAt).toBe(instant(90 * H).toISOString())

    // Rejeu de la même clé : résultat initial restitué, aucune nouvelle version.
    const rejeu = await deplacerOperation(pool, cmd)
    expect(rejeu.rejoue).toBe(true)
    expect(rejeu.version).toBe(2)
    expect(rejeu.segments).toEqual(deplacement.segments)
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(2)

    // Même clé avec un contenu différent : conflit d.idempotence.
    await expect(
      deplacerOperation(pool, { ...cmd, nouveauDebut: instant(86 * H) }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })

    // Version périmée : 412 métier VERSION_STALE, aucune mutation.
    await expect(
      deplacerOperation(pool, commandeDeplacement(monde, {
        operationId: opA.id, nouveauDebut: instant(87 * H), versionAttendue: 1, contexte: ctx,
      })),
    ).rejects.toMatchObject({ code: 'VERSION_STALE' })
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(2)

    // Collision : refus intégral avec violation expliquée et trace du refus hors transaction.
    const collision = commandeDeplacement(monde, {
      operationId: opA.id, nouveauDebut: instant(90 * H), versionAttendue: 2, contexte: ctx,
    })
    const erreur = await deplacerOperation(pool, collision).then(() => null, e => e)
    expect(erreur).toBeInstanceOf(ErreurCommandePlanning)
    expect(erreur.code).toBe('CONFLICT')
    expect(erreur.violations.some((v: { code: string }) => v.code === 'RESOURCE_CAPACITY')).toBe(true)
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(2)
    const refus = await pool.query(
      `SELECT result FROM audit_event WHERE action = 'plan.moved' AND correlation_id = $1`,
      [collision.correlationId],
    )
    expect(refus.rows[0]?.result).toBe('refused')

    // Audit et outbox de la commande acceptée.
    const audit = await pool.query(
      `SELECT result, payload->>'version' AS version FROM audit_event
       WHERE action = 'plan.moved' AND correlation_id = $1 AND result = 'ok'`,
      [cmd.correlationId],
    )
    expect(audit.rows[0]).toMatchObject({ result: 'ok', version: '2' })
    const evenements = await enTransaction(pool, client => lireEvenementsNonPublies(client, monde.sectionId))
    const commited = evenements.filter(e => e.eventType === 'plan.committed')
    expect(commited.map(e => (e.payload as { planVersion: number }).planVersion)).toEqual([1, 2])
    await enTransaction(pool, client => marquerEvenementsPublies(client, evenements.map(e => e.id)))
    const apres = await enTransaction(pool, client => lireEvenementsNonPublies(client, monde.sectionId))
    expect(apres).toHaveLength(0)
  })

  it('applique les règles de réglage à l’engagement initial sans créer de version si elles sont violées', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId, { setupKey: 'FAM-A' })
    const opB = await operation(monde.slotId, { setupKey: 'FAM-B' })
    const ctx = {
      ...contexte([opA, opB], [{ id: monde.slotId }]),
      setupRules: [{ fromSetupKey: 'FAM-A', toSetupKey: 'FAM-B', setupSeconds: 600 }],
    }
    await expect(engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H },
      { operationId: opB.id, slotId: monde.slotId, debut: 81 * H, fin: 82 * H },
    ], ctx)).rejects.toMatchObject({
      code: 'CONFLICT',
      violations: expect.arrayContaining([expect.objectContaining({ code: 'SETUP_CONFLICT', operationId: opB.id })]),
    })
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(0)
  })

  it('contrôle les droits côté serveur et refuse un engagement initial invalide', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const opB = await operation(monde.slotId)
    const ctx = contexte([opA, opB], [{ id: monde.slotId }])

    // Le lecteur ne possède pas planning.move : refus par défaut.
    await expect(
      engagerVersionInitiale(pool, {
        sectionId: monde.sectionId,
        acteurId: monde.lecteurId,
        correlationId: crypto.randomUUID(),
        cleIdempotence: crypto.randomUUID(),
        motif: 'Tentative lecteur',
        segments: [{ operationId: opA.id, slotId: monde.slotId, startAt: instant(80 * H), endAt: instant(81 * H) }],
        contexte: ctx,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    // Chevauchement à l.engagement initial : refusé par la vérification métier.
    await expect(
      engagerInitial(monde, [
        { operationId: opA.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H },
        { operationId: opB.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H },
      ], ctx),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(0)

    // Un second engagement initial sur une section déjà engagée est refusé.
    await engagerInitial(monde, [{ operationId: opA.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H }], ctx)
    await expect(
      engagerInitial(monde, [{ operationId: opB.id, slotId: monde.slotId, debut: 90 * H, fin: 91 * H }], ctx),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })
})

// ---------------------------------------------------------------------------
// Verrous : pose, retrait audité, déplacement avec verrou dans la transaction.
// ---------------------------------------------------------------------------

avecBase('Verrous manuels (REQ-GANTT-004)', () => {
  it('pose un verrou avec auteur, motif, périmètre et version, puis le retire avec audit', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const ctx = contexte([opA], [{ id: monde.slotId }])
    await engagerInitial(monde, [{ operationId: opA.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H }], ctx)

    const pose = await poserVerrou(pool, {
      sectionId: monde.sectionId,
      operationId: opA.id,
      versionAttendue: 1,
      motif: 'Créneau confirmé avec l’atelier',
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      contexte: ctx,
    })
    expect(pose.version).toBe(1)

    const verrous = await lireVerrous(pool, monde.sectionId)
    expect(verrous).toHaveLength(1)
    expect(verrous[0]).toMatchObject({
      operationId: opA.id,
      slotId: monde.slotId,
      authorId: monde.ordonnanceurId,
      motive: 'Créneau confirmé avec l’atelier',
      version: 1,
      removedAt: null,
    })
    // Périmètre = enveloppe des segments de l.opération.
    expect(verrous[0]!.startAt).toBe(instant(80 * H).toISOString())
    expect(verrous[0]!.endAt).toBe(instant(81 * H).toISOString())

    // Déplacement d.une opération verrouillée : refusé.
    await expect(
      deplacerOperation(pool, commandeDeplacement(monde, {
        operationId: opA.id, nouveauDebut: instant(85 * H), versionAttendue: 1, contexte: ctx,
      })),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // Double pose et motif vide : refusés.
    await expect(
      poserVerrou(pool, {
        sectionId: monde.sectionId, operationId: opA.id, versionAttendue: 1, motif: 'Autre motif',
        acteurId: monde.ordonnanceurId, correlationId: crypto.randomUUID(),
        cleIdempotence: crypto.randomUUID(), contexte: ctx,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      poserVerrou(pool, {
        sectionId: monde.sectionId, operationId: opA.id, versionAttendue: 1, motif: ' ',
        acteurId: monde.ordonnanceurId, correlationId: crypto.randomUUID(),
        cleIdempotence: crypto.randomUUID(), contexte: ctx,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CONTENT' })

    // Retrait sans motif refusé, retrait motivé audité.
    await expect(
      retirerVerrou(pool, {
        verrouId: pose.lockId, acteurId: monde.ordonnanceurId,
        correlationId: crypto.randomUUID(), cleIdempotence: crypto.randomUUID(), motif: '',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CONTENT' })
    const retrait = await retirerVerrou(pool, {
      verrouId: pose.lockId, acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(), cleIdempotence: crypto.randomUUID(),
      motif: 'Levée approuvée par le superviseur',
    })
    expect(retrait.verrouId).toBe(pose.lockId)

    const apres = await lireVerrous(pool, monde.sectionId)
    expect(apres[0]!.removedAt).not.toBeNull()
    expect(apres[0]!.removalMotive).toBe('Levée approuvée par le superviseur')
    expect(apres[0]!.removedBy).toBe(monde.ordonnanceurId)
    const audit = await pool.query(
      'SELECT action, result FROM audit_event WHERE entity_id = $1 ORDER BY id',
      [pose.lockId],
    )
    // Journal : pose, trace du refus (retrait sans motif) puis retrait accepté.
    expect(audit.rows.map(r => `${r.action}:${r.result}`)).toEqual(['lock.added:ok', 'lock.removed:refused', 'lock.removed:ok'])

    // L.opération redevient déplaçable après retrait du verrou.
    const deplacement = await deplacerOperation(pool, commandeDeplacement(monde, {
      operationId: opA.id, nouveauDebut: instant(85 * H), versionAttendue: 1, contexte: ctx,
    }))
    expect(deplacement.version).toBe(2)
  })

  it('verrouille dans la même transaction qu.un déplacement (option explicite)', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const opB = await operation(monde.slotId)
    const ctx = contexte([opA, opB], [{ id: monde.slotId }])
    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H },
      { operationId: opB.id, slotId: monde.slotId, debut: 90 * H, fin: 91 * H },
    ], ctx)

    const r = await deplacerOperation(pool, commandeDeplacement(monde, {
      operationId: opB.id,
      nouveauDebut: instant(95 * H),
      versionAttendue: 1,
      contexte: ctx,
      verrou: { motif: 'Créneau confirmé avec l’atelier' },
    }))
    expect(r.version).toBe(2)

    const verrous = await lireVerrous(pool, monde.sectionId)
    expect(verrous).toHaveLength(1)
    expect(verrous[0]).toMatchObject({ operationId: opB.id, version: 2 })
    expect(verrous[0]!.startAt).toBe(instant(95 * H).toISOString())

    // Outbox : engagement et verrou émis dans la même transaction.
    const evenements = await enTransaction(pool, client => lireEvenementsNonPublies(client, monde.sectionId))
    expect(evenements.map(e => e.eventType).sort()).toEqual(['lock.changed', 'plan.committed', 'plan.committed'])
    const lockChanged = evenements.find(e => e.eventType === 'lock.changed')!
    expect(lockChanged.payload).toMatchObject({ planVersion: 2, action: 'added', operationId: opB.id })
  })
})

// ---------------------------------------------------------------------------
// TX-01 : concurrence sur PostgreSQL réel.
// ---------------------------------------------------------------------------

avecBase('TX-01 · concurrence et réservations', () => {
  it('deux sessions disputent un créneau vide : une seule réservation réussit', async () => {
    const monde = await creerMonde()
    const opC = await operation(monde.slotId)
    const opD = await operation(monde.slotId)
    const ctx = contexte([opC, opD], [{ id: monde.slotId }])
    await engagerInitial(monde, [
      { operationId: opC.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H },
      { operationId: opD.id, slotId: monde.slotId, debut: 90 * H, fin: 91 * H },
    ], ctx)

    const cmdC = commandeDeplacement(monde, { operationId: opC.id, nouveauDebut: instant(100 * H), versionAttendue: 1, contexte: ctx })
    const cmdD = commandeDeplacement(monde, { operationId: opD.id, nouveauDebut: instant(100 * H), versionAttendue: 1, contexte: ctx })
    const [rC, rD] = await Promise.allSettled([deplacerOperation(pool, cmdC), deplacerOperation(pool, cmdD)])

    const succes = [rC, rD].filter(r => r.status === 'fulfilled')
    const echecs = [rC, rD].filter(r => r.status === 'rejected')
    expect(succes).toHaveLength(1)
    expect(echecs).toHaveLength(1)
    const raison = (echecs[0] as PromiseRejectedResult).reason as ErreurCommandePlanning
    expect(['VERSION_STALE', 'CONFLICT']).toContain(raison.code)

    // Une seule version créée ; la projection active ne chevauche personne.
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(2)
    const actifs = await pool.query(
      'SELECT operation_id, start_at FROM plan_segment_active WHERE section_id = $1',
      [monde.sectionId],
    )
    expect(actifs.rows).toHaveLength(2)
    const disputed = actifs.rows.filter(r => r.start_at.getTime() === instant(100 * H).getTime())
    expect(disputed).toHaveLength(1)
  })

  it('la contrainte d.exclusion interdit tout chevauchement, même hors protocole applicatif', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const opB = await operation(monde.slotId)
    const ctx = contexte([opA], [{ id: monde.slotId }])
    await engagerInitial(monde, [{ operationId: opA.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H }], ctx)
    const versionId = (await pool.query('SELECT id FROM plan_version WHERE section_id = $1', [monde.sectionId])).rows[0]!.id

    const c1 = await pool.connect()
    const c2 = await pool.connect()
    try {
      await c1.query('BEGIN')
      await c2.query('BEGIN')
      const sql = `INSERT INTO plan_segment_active (section_id, version_id, operation_id, slot_id, start_at, end_at)
                   VALUES ($1, $2, $3, $4, $5, $6)`
      const p1 = c1.query(sql, [monde.sectionId, versionId, opA.id, monde.slotId, instant(120 * H), instant(121 * H)])
        .then(() => c1.query('COMMIT'))
      const p2 = c2.query(sql, [monde.sectionId, versionId, opB.id, monde.slotId, instant(120 * H), instant(121 * H)])
        .then(() => c2.query('COMMIT'))
      const [r1, r2] = await Promise.allSettled([p1, p2])
      const echecs = [r1, r2].filter(r => r.status === 'rejected')
      expect(echecs).toHaveLength(1)
      // Exclusion violée (23P01) ou interblocage entre réservations concurrentes (40P01) :
      // dans les deux cas, une seule réservation aboutit.
      expect(['23P01', '40P01']).toContain(((echecs[0] as PromiseRejectedResult).reason as { code: string }).code)
    } finally {
      await Promise.allSettled([c1.query('ROLLBACK'), c2.query('ROLLBACK')])
      c1.release()
      c2.release()
      await pool.query('DELETE FROM plan_segment_active WHERE section_id = $1 AND start_at = $2', [monde.sectionId, instant(120 * H)])
    }
  })

  it('deux slots autorisés mais un seul opérateur : la revalidation refuse le dépassement', async () => {
    const monde = await creerMonde()
    const { slotId: slot2 } = await enTransaction(pool, client => creerRessource(client, monde.sectionId, 'M-02', 'broche-2'))
    const poolId = await enTransaction(pool, client => creerPoolEffectif(client, monde.sectionId, 'EQUIPE-A'))
    const opE = await operation(monde.slotId, { workforce: [{ poolId, count: 1 }] })
    const opF = await operation(slot2, { workforce: [{ poolId, count: 1 }] })
    const ctx = contexte(
      [opE, opF],
      [{ id: monde.slotId }, { id: slot2 }],
      [{ poolId, start: 0, end: HORIZON, headcount: 1 }],
    )
    await engagerInitial(monde, [
      { operationId: opE.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H },
      { operationId: opF.id, slotId: slot2, debut: 90 * H, fin: 91 * H },
    ], ctx)

    // Amener opF en simultané avec opE : besoin 2 > effectif 1.
    const erreur = await deplacerOperation(pool, commandeDeplacement(monde, {
      operationId: opF.id, nouveauDebut: instant(80 * H), versionAttendue: 1, contexte: ctx,
    })).then(() => null, e => e)
    expect(erreur).toMatchObject({ code: 'CONFLICT' })
    expect(erreur.violations.some((v: { code: string }) => v.code === 'WORKFORCE_CAPACITY')).toBe(true)
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(1)
  })

  it('ajout d.une maintenance concurrente : exceptions relues dans la transaction de commande', async () => {
    // (a) Maintenance déjà engagée : déplacement refusé, aucune mutation, trace du refus.
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const ctx = contexte([opA], [{ id: monde.slotId }])
    await engagerInitial(monde, [{ operationId: opA.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H }], ctx)
    await creerCalendrierAssigne(monde, [
      { kind: 'maintenance', debut: instant(100 * H), fin: instant(101 * H), label: 'Maintenance' },
    ])
    const cmd = commandeDeplacement(monde, { operationId: opA.id, nouveauDebut: instant(100 * H), versionAttendue: 1, contexte: ctx })
    const erreur = await deplacerOperation(pool, cmd).then(() => null, e => e)
    expect(erreur).toMatchObject({ code: 'CONFLICT' })
    expect(erreur.violations.some((v: { code: string }) => v.code === 'CALENDAR_CAPACITY')).toBe(true)
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(1)
    const refus = await pool.query(
      `SELECT result FROM audit_event WHERE action = 'plan.moved' AND correlation_id = $1`,
      [cmd.correlationId],
    )
    expect(refus.rows[0]?.result).toBe('refused')

    // (b) Concurrence orchestrée : le chemin calendrier prend le même verrou de section
    // (REQ-GANTT-005) et committing sa maintenance pendant que la commande attend.
    const monde2 = await creerMonde()
    const opA2 = await operation(monde2.slotId)
    const ctx2 = contexte([opA2], [{ id: monde2.slotId }])
    await engagerInitial(monde2, [{ operationId: opA2.id, slotId: monde2.slotId, debut: 80 * H, fin: 81 * H }], ctx2)
    const calendarId = await creerCalendrierAssigne(monde2, [])

    const clientB = await pool.connect()
    try {
      await clientB.query('BEGIN')
      await clientB.query('SELECT id FROM section WHERE id = $1 FOR UPDATE', [monde2.sectionId])
      await clientB.query(
        'SELECT id FROM plan_version WHERE section_id = $1 ORDER BY version DESC LIMIT 1 FOR UPDATE',
        [monde2.sectionId],
      )
      const cmd2 = commandeDeplacement(monde2, {
        operationId: opA2.id, nouveauDebut: instant(100 * H), versionAttendue: 1, contexte: ctx2,
      })
      const enAttente = deplacerOperation(pool, cmd2)
      await new Promise(resolve => setTimeout(resolve, 300))
      await clientB.query(
        `INSERT INTO calendar_exception (calendar_id, kind, start_at, end_at, label)
         VALUES ($1, 'maintenance', $2, $3, 'Maintenance concurrente')`,
        [calendarId, instant(100 * H), instant(101 * H)],
      )
      await clientB.query('COMMIT')

      const erreur2 = await enAttente.then(() => null, e => e)
      expect(erreur2).toMatchObject({ code: 'CONFLICT' })
      expect(erreur2.violations.some((v: { code: string }) => v.code === 'CALENDAR_CAPACITY')).toBe(true)
      expect(await lireVersions(pool, monde2.sectionId)).toHaveLength(1)
    } finally {
      await clientB.query('ROLLBACK').catch(() => {})
      clientB.release()
    }
  })
})

// ---------------------------------------------------------------------------
// HIS-01 : historique relu et prévisualisation de restauration.
// ---------------------------------------------------------------------------

avecBase('HIS-01 · historique et restauration', () => {
  it('relit chaque version après déplacement et verrou, et refuse une restauration sur maintenance apparue', async () => {
    const monde = await creerMonde()
    const opA = await operation(monde.slotId)
    const opB = await operation(monde.slotId)
    const ctx = contexte([opA, opB], [{ id: monde.slotId }])
    await engagerInitial(monde, [
      { operationId: opA.id, slotId: monde.slotId, debut: 80 * H, fin: 81 * H },
      { operationId: opB.id, slotId: monde.slotId, debut: 90 * H, fin: 91 * H },
    ], ctx, 'Plan initial')

    const d1 = await deplacerOperation(pool, commandeDeplacement(monde, {
      operationId: opA.id, nouveauDebut: instant(85 * H), versionAttendue: 1, contexte: ctx, motif: 'Déplacement A',
    }))
    expect(d1.version).toBe(2)
    await poserVerrou(pool, {
      sectionId: monde.sectionId, operationId: opB.id, versionAttendue: 2, motif: 'Verrou B',
      acteurId: monde.ordonnanceurId, correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(), contexte: ctx,
    })
    const d2 = await deplacerOperation(pool, commandeDeplacement(monde, {
      operationId: opA.id, nouveauDebut: instant(88 * H), versionAttendue: 2, contexte: ctx, motif: 'Second déplacement A',
    }))
    expect(d2.version).toBe(3)

    // Relecture de chaque version : parent, source, acteur, motif, segments, modifications.
    const versions = await lireVersions(pool, monde.sectionId)
    expect(versions.map(v => v.version)).toEqual([1, 2, 3])
    expect(versions[0]!.parentVersionId).toBeNull()
    expect(versions[1]!.parentVersionId).toBe(versions[0]!.id)
    expect(versions[2]!.parentVersionId).toBe(versions[1]!.id)
    expect(versions.every(v => v.source === 'manual' && v.actorId === monde.ordonnanceurId)).toBe(true)
    expect(versions.map(v => v.motive)).toEqual(['Plan initial', 'Déplacement A', 'Second déplacement A'])
    // v1 conserve ses segments d.origine, jamais réécrite.
    expect(versions[0]!.segments.find(s => s.operationId === opA.id)!.startAt).toBe(instant(80 * H).toISOString())
    // v2 porte la modification avant / après de opA.
    expect(versions[1]!.changes).toHaveLength(1)
    expect(versions[1]!.changes[0]!.operationId).toBe(opA.id)
    expect(versions[1]!.changes[0]!.before[0]!.startAt).toBe(instant(80 * H).toISOString())
    expect(versions[1]!.changes[0]!.after[0]!.startAt).toBe(instant(85 * H).toISOString())
    // Verrou relu avec sa version de pose.
    const verrous = await lireVerrous(pool, monde.sectionId)
    expect(verrous).toHaveLength(1)
    expect(verrous[0]!.version).toBe(2)

    // Prévisualisation de restauration de v1 : contraintes inchangées → proposition.
    const preview = await previsualiserRestaurationVersion(pool, {
      sectionId: monde.sectionId,
      versionId: versions[0]!.id,
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      contexte: ctx,
    })
    expect(preview.ok).toBe(true)
    if (preview.ok) {
      expect(preview.segments.find(s => s.operationId === opA.id)!.startAt).toBe(instant(80 * H).toISOString())
    }

    // Droits : le lecteur ne peut pas prévisualiser une restauration (refus par défaut).
    await expect(
      previsualiserRestaurationVersion(pool, {
        sectionId: monde.sectionId,
        versionId: versions[0]!.id,
        acteurId: monde.lecteurId,
        correlationId: crypto.randomUUID(),
        contexte: ctx,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    // Une maintenance apparue sur les segments cibles fait refuser la restauration.
    await creerCalendrierAssigne(monde, [
      { kind: 'maintenance', debut: instant(80 * H), fin: instant(81 * H), label: 'Maintenance apparue' },
    ])
    const preview2 = await previsualiserRestaurationVersion(pool, {
      sectionId: monde.sectionId,
      versionId: versions[0]!.id,
      acteurId: monde.ordonnanceurId,
      correlationId: crypto.randomUUID(),
      contexte: ctx,
    })
    expect(preview2.ok).toBe(false)
    if (!preview2.ok) {
      expect(preview2.violations.some(v => v.code === 'CALENDAR_CAPACITY')).toBe(true)
    }
    // Aucun effacement de l.historique : les trois versions sont toujours là.
    expect(await lireVersions(pool, monde.sectionId)).toHaveLength(3)
  })
})
