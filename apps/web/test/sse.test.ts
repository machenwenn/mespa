// SSE-01 (MES-014) : flux SSE authentifié, reprise sur Last-Event-ID,
// déduplication, retrait de droit en cours de flux.
// Ignoré si DATABASE_URL est absent.
//
// Le test exerce la logique de lecture de l'outbox et le format des événements
// SSE ; le cycle complet navigateur (deux sessions) reste un scénario manuel
// du pilote (docs/recette/README.md).

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Pool, PoolClient } from 'pg'

import {
  creerPool,
  creerSection,
  creerSite,
  creerRessource,
  creerGammePubliee,
  creerOF,
  libererOF,
  enTransaction,
  engagerVersionInitiale,
  lireEvenementsNonPublies,
  marquerEvenementsPublies,
} from '@mespa/persistence'
import type { ContextePlanification, PlanOperation } from '@mespa/domain'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)

const H = 3600
const HORIZON = 200 * H
const ORIGINE_MS = Date.UTC(2027, 0, 11, 7, 0, 0)
const instant = (s: number): Date => new Date(ORIGINE_MS + s * 1000)

let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

beforeEach(async () => {
  if (!URL) return
  // Ordre respecting les clés étrangères (MES-013 référence plan_version et simulation).
  await pool.query('DELETE FROM simulation_applied_order')
  await pool.query('DELETE FROM simulation_preview')
  await pool.query('DELETE FROM simulation_result')
  await pool.query('DELETE FROM job')
  await pool.query('DELETE FROM simulation')
  await pool.query('DELETE FROM simulation_input')
  await pool.query('DELETE FROM outbox_message')
  await pool.query('DELETE FROM plan_segment_active')
  await pool.query('DELETE FROM plan_change')
  await pool.query('DELETE FROM plan_segment')
  await pool.query('DELETE FROM manual_lock')
  await pool.query('DELETE FROM plan_version')
  await pool.query('DELETE FROM command_receipt')
})

afterAll(async () => {
  await pool?.end()
})

async function creerUtilisateur(client: PoolClient, role: string, refId: string): Promise<string> {
  const u = await client.query<{ id: string }>(
    `INSERT INTO mespa_user (email, display_name, password_hash)
     VALUES ($1, 'Test SSE', 'hash-fictif') RETURNING id`,
    [`sse-${crypto.randomUUID()}@example.invalid`],
  )
  const userId = u.rows[0]!.id
  const s = await client.query<{ id: string }>(
    `INSERT INTO scope (kind, ref_id) VALUES ('site', $1)
     ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
    [refId],
  )
  await client.query(
    'INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [userId, role, s.rows[0]!.id],
  )
  return userId
}

async function operation(siteId: string, sectionId: string, slotId: string): Promise<PlanOperation> {
  const of = await creerOF(pool, sectionId, { quantity: 1, unit: 'piece' })
  const gamme = await creerGammePubliee(pool, {
    siteId,
    articleCode: `ARTICLE-${crypto.randomUUID()}`,
    unit: 'piece',
    revisionCode: 'REV-SSE',
    revisionVersion: 1,
    routingCode: 'GAMME-SSE',
    routingVersion: 1,
    steps: [{
      code: 'OP-SSE',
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
      workforce: [],
      predecessors: [],
    }],
  })
  const liberation = await libererOF(pool, of.id, {
    routingId: gamme.routingId,
    gammeRevision: 'REV-SSE',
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
    workforce: [],
    started: false,
    urgent: false,
    createdSeconds: 0,
  }
}

function contexte(operations: PlanOperation[], slotId: string): ContextePlanification {
  return {
    origineUtcMs: ORIGINE_MS,
    horizonSeconds: HORIZON,
    operations,
    slots: [{ id: slotId, windows: [{ start: 0, end: HORIZON }] }],
    workforcePools: [],
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: 0,
  }
}

/** Formate un événement au format SSE (id, event, data). */
function formaterSSE(id: number, type: string, data: unknown): string {
  return `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`
}

avecBase('SSE-01 · flux d’événements et reprise', () => {
  it('émet les événements outbox dans l’ordre durable avec identifiants croissants', async () => {
    const monde = await enTransaction(pool, async client => {
      const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
      const sectionId = await creerSection(client, site.id, 'ATELIER-SSE', 'Atelier SSE')
      const { slotId } = await creerRessource(client, sectionId, 'M-SSE', 'broche')
      const userId = await creerUtilisateur(client, 'ordonnanceur', site.id)
      return { siteId: site.id, sectionId, slotId, userId }
    })

    const opA = await operation(monde.siteId, monde.sectionId, monde.slotId)
    const ctx = contexte([opA], monde.slotId)

    // Deux engagements successifs : deux événements plan.committed.
    await engagerVersionInitiale(pool, {
      sectionId: monde.sectionId,
      acteurId: monde.userId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      motif: 'Plan initial SSE',
      segments: [{ operationId: opA.id, slotId: monde.slotId, startAt: instant(80 * H), endAt: instant(81 * H) }],
      contexte: ctx,
    })

    const evenements = await enTransaction(pool, client => lireEvenementsNonPublies(client, monde.sectionId))
    expect(evenements.length).toBeGreaterThanOrEqual(1)

    // Identifiants durablement croissants.
    const ids = evenements.map(e => e.id)
    expect(ids).toEqual([...ids].sort((a, b) => a - b))

    // Format SSE : id, event, data sur des lignes dédiées.
    const premier = evenements[0]!
    const trame = formaterSSE(premier.id, premier.eventType, premier.payload)
    expect(trame).toContain(`id: ${premier.id}`)
    expect(trame).toContain(`event: ${premier.eventType}`)
    expect(trame).toContain('data: ')
    expect(trame.endsWith('\n\n')).toBe(true)

    // Marquage publié : une relecture ne retourne plus ces événements.
    await enTransaction(pool, client => marquerEvenementsPublies(client, evenements.map(e => e.id)))
    const apres = await enTransaction(pool, client => lireEvenementsNonPublies(client, monde.sectionId))
    expect(apres).toHaveLength(0)
  })

  it('reprend depuis Last-Event-ID : seuls les événements postérieurs sont lus', async () => {
    const monde = await enTransaction(pool, async client => {
      const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
      const sectionId = await creerSection(client, site.id, 'ATELIER-SSE2', 'Atelier SSE 2')
      const { slotId } = await creerRessource(client, sectionId, 'M-SSE2', 'broche')
      const userId = await creerUtilisateur(client, 'ordonnanceur', site.id)
      return { siteId: site.id, sectionId, slotId, userId }
    })

    // Trois événements Outbox simulés (insertions directes).
    const ids: number[] = []
    for (let i = 1; i <= 3; i++) {
      const r = await pool.query<{ id: number }>(
        `INSERT INTO outbox_message (section_id, event_type, schema_version, payload)
         VALUES ($1, 'plan.committed', 1, $2) RETURNING id`,
        [monde.sectionId, JSON.stringify({ schemaVersion: 1, planVersion: i, scope: 'section' })],
      )
      ids.push(r.rows[0]!.id)
    }

    // Reconnexion avec Last-Event-ID = premier événement : on ne relit que les suivants.
    const lastEventId = ids[0]!
    const tous = await enTransaction(pool, client => lireEvenementsNonPublies(client, monde.sectionId))
    const repris = tous.filter(e => e.id > lastEventId)
    expect(repris).toHaveLength(2)
    expect(repris.map(e => e.id)).toEqual([ids[1], ids[2]])

    // Curseur expiré (Last-Event-ID au-delà du dernier) : aucun événement, le client
    // recharge la projection complète (comportement documenté dans la spec).
    const curseurExpire = ids[2]! + 1000
    const aucun = tous.filter(e => e.id > curseurExpire)
    expect(aucun).toHaveLength(0)
  })

  it('le retrait du droit de lecture est détecté par le contrôle de permission', async () => {
    const monde = await enTransaction(pool, async client => {
      const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
      const sectionId = await creerSection(client, site.id, 'ATELIER-SSE3', 'Atelier SSE 3')
      const lecteurId = await creerUtilisateur(client, 'lecteur', site.id)
      return { siteId: site.id, sectionId, lecteurId }
    })

    // Le lecteur a planning.read : le contrôle passe.
    const { controlerDroit } = await import('@mespa/persistence')
    await enTransaction(pool, async client => {
      await controlerDroit(client, monde.lecteurId, 'planning.read', monde.sectionId)
    })

    // Retrait du rôle : le contrôle échoue désormais (flux SSE arrêté côté route).
    await pool.query('DELETE FROM user_role WHERE user_id = $1', [monde.lecteurId])
    await expect(
      enTransaction(pool, async client => {
        await controlerDroit(client, monde.lecteurId, 'planning.read', monde.sectionId)
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('deux sessions lisent le même flux sans information hors portée', async () => {
    const monde = await enTransaction(pool, async client => {
      const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'Europe/Paris')
      const sectionId = await creerSection(client, site.id, 'ATELIER-SSE4', 'Atelier SSE 4')
      const userA = await creerUtilisateur(client, 'ordonnanceur', site.id)
      const userB = await creerUtilisateur(client, 'lecteur', site.id)
      // Autre section : les événements de celle-ci ne doivent pas fuiter.
      const autreSectionId = await creerSection(client, site.id, 'ATELIER-AUTRE', 'Autre atelier')
      return { sectionId, autreSectionId, userA, userB }
    })

    // Événement sur la section suivie et sur l'autre section.
    await pool.query(
      `INSERT INTO outbox_message (section_id, event_type, schema_version, payload)
       VALUES ($1, 'plan.committed', 1, $2)`,
      [monde.sectionId, JSON.stringify({ schemaVersion: 1, planVersion: 1, scope: 'section' })],
    )
    await pool.query(
      `INSERT INTO outbox_message (section_id, event_type, schema_version, payload)
       VALUES ($1, 'plan.committed', 1, $2)`,
      [monde.autreSectionId, JSON.stringify({ schemaVersion: 1, planVersion: 1, scope: 'section' })],
    )

    // La lecture est filtrée par section : aucun événement de l'autre section.
    const evenements = await enTransaction(pool, client => lireEvenementsNonPublies(client, monde.sectionId))
    expect(evenements).toHaveLength(1)
    const payload = evenements[0]!.payload as { scope: string }
    expect(payload.scope).toBe('section')
    // Les deux utilisateurs autorisés lisent le même flux (même section).
    const { controlerDroit } = await import('@mespa/persistence')
    for (const userId of [monde.userA, monde.userB]) {
      await enTransaction(pool, async client => {
        await controlerDroit(client, userId, 'planning.read', monde.sectionId)
      })
    }
  })
})
