import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool, PoolClient } from 'pg'

import {
  DEFAULT_OBJECTIVE_LEVELS,
  DEFAULT_PRIORITY_CRITERIA,
  initialSchedulingProfile,
  type CreateSimulation,
  type SchedulingProfileDefinition,
} from '@mespa/contracts'
import type { EtapeGamme } from '@mespa/domain'

import {
  apercuProfil,
  creerGammePubliee,
  creerOF,
  creerPool,
  creerRessource,
  creerSection,
  creerSite,
  enTransaction,
  libererOF,
  lireEntreeSimulation,
  listerProfils,
  publierProfil,
  soumettreSimulationServeur,
} from '../src/index.js'

const URL = process.env.DATABASE_URL
const avecBase = describe.skipIf(!URL)
const REFERENCE = new Date('2027-01-11T07:00:00Z')
let pool: Pool

beforeAll(async () => {
  if (!URL) return
  pool = creerPool(URL)
  await pool.query('SELECT 1')
})

afterAll(async () => {
  await pool?.end()
})

async function user(client: PoolClient, siteId: string, role: string): Promise<string> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO mespa_user (email, display_name, password_hash)
     VALUES ($1, $2, 'hash-fictif') RETURNING id`,
    [`pri-${crypto.randomUUID()}@example.invalid`, `Utilisateur ${role} PRI-02`],
  )
  const userId = result.rows[0]!.id
  const scope = await client.query<{ id: string }>(
    `INSERT INTO scope (kind, ref_id) VALUES ('site', $1)
     ON CONFLICT (kind, ref_id) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`,
    [siteId],
  )
  await client.query(
    'INSERT INTO user_role (user_id, role_code, scope_id) VALUES ($1, $2, $3)',
    [userId, role, scope.rows[0]!.id],
  )
  return userId
}

async function profile(client: PoolClient, sectionId: string): Promise<string> {
  const definition = initialSchedulingProfile('PROFIL-PRI-02')
  definition.zones = { frozenUntilSeconds: 0, limitedUntilSeconds: 1 }
  const result = await client.query<{ id: string }>(
    `INSERT INTO scheduling_profile (
       section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
     ) VALUES ($1, $2, 1, $3, $4, 0, 1) RETURNING id`,
    [sectionId, definition.code, JSON.stringify(definition.priorities), JSON.stringify(definition.objective)],
  )
  return result.rows[0]!.id
}

async function world() {
  const base = await enTransaction(pool, async client => {
    const site = await creerSite(client, `site-${crypto.randomUUID().slice(0, 8)}`, 'UTC')
    const sectionId = await creerSection(client, site.id, 'PRI-02', 'Section PRI-02')
    const { slotId } = await creerRessource(client, sectionId, 'M-PRI-02', 'Slot PRI-02')
    const profileId = await profile(client, sectionId)
    const adminId = await user(client, site.id, 'admin')
    const readerId = await user(client, site.id, 'lecteur')
    const calendar = await client.query<{ id: string }>(
      'INSERT INTO calendar (site_id, label) VALUES ($1, $2) RETURNING id',
      [site.id, 'Calendrier PRI-02'],
    )
    const cycle = await client.query<{ id: string }>(
      'INSERT INTO calendar_cycle (calendar_id, label) VALUES ($1, $2) RETURNING id',
      [calendar.rows[0]!.id, 'Continu PRI-02'],
    )
    await client.query(
      `INSERT INTO calendar_shift (cycle_id, days_of_week, start_local, end_local)
       VALUES ($1, $2, '00:00', '23:59')`,
      [cycle.rows[0]!.id, [1, 2, 3, 4, 5, 6, 7]],
    )
    const resource = await client.query<{ id: string }>('SELECT id FROM resource WHERE section_id = $1', [sectionId])
    await client.query(
      `INSERT INTO calendar_assignment (calendar_id, resource_id, cycle_id, from_at, to_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [calendar.rows[0]!.id, resource.rows[0]!.id, cycle.rows[0]!.id, new Date(REFERENCE.getTime() - 86_400_000), new Date(REFERENCE.getTime() + 100 * 86_400_000)],
    )
    return { siteId: site.id, sectionId, slotId, profileId, adminId, readerId }
  })
  const gamme = await creerGammePubliee(pool, {
    siteId: base.siteId,
    articleCode: `ARTICLE-PRI-${crypto.randomUUID().slice(0, 8)}`,
    unit: 'piece',
    revisionCode: 'REV-PRI-02',
    revisionVersion: 1,
    routingCode: 'GAMME-PRI-02',
    routingVersion: 1,
    steps: [{
      code: 'OP-PRI-02',
      position: 1,
      quantityReference: 1,
      quantityUnit: 'piece',
      rawTimeSeconds: 3600,
      rawTimeUnit: 'second',
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      efficiencyUnit: 'ratio',
      interruptible: false,
      pauseRule: 'AUCUNE',
      slotIds: [base.slotId],
      workforce: [],
      predecessors: [],
    } satisfies EtapeGamme],
  })
  const urgent = await creerOF(pool, base.sectionId, {
    quantity: 1,
    unit: 'piece',
    articleRevisionId: gamme.articleRevisionId,
    dueAt: new Date(REFERENCE.getTime() + 3_600_000),
    ref: { source: 'ERP-FICTIF', number: `PRI-U-${crypto.randomUUID()}`, observedAt: REFERENCE },
  })
  const older = await creerOF(pool, base.sectionId, {
    quantity: 1,
    unit: 'piece',
    articleRevisionId: gamme.articleRevisionId,
    dueAt: new Date(REFERENCE.getTime() + 3_600_000),
    ref: { source: 'ERP-FICTIF', number: `PRI-A-${crypto.randomUUID()}`, observedAt: REFERENCE },
  })
  await pool.query(
    `UPDATE work_order SET created_at = $2, urgency_declared = TRUE,
       urgency_motive = 'Urgence fictive PRI-02', urgency_author_id = $3,
       urgency_valid_until = $4, urgency_weight = 1 WHERE id = $1`,
    [urgent.id, REFERENCE, base.adminId, new Date(REFERENCE.getTime() + 3_600_000)],
  )
  await pool.query('UPDATE work_order SET created_at = $2 WHERE id = $1', [older.id, new Date(REFERENCE.getTime() - 86_400_000)])
  const urgentRelease = await libererOF(pool, urgent.id, {
    routingId: gamme.routingId,
    gammeRevision: 'REV-PRI-02',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: REFERENCE })
  const olderRelease = await libererOF(pool, older.id, {
    routingId: gamme.routingId,
    gammeRevision: 'REV-PRI-02',
    gammeVersion: 1,
    quantite: 1,
    unite: 'piece',
    versionCalcul: '1',
  }, { at: REFERENCE })
  return {
    ...base,
    urgentId: urgent.id,
    olderId: older.id,
    operationIds: [urgentRelease.operationIds[0]!, olderRelease.operationIds[0]!],
  }
}

function inverted(definition: SchedulingProfileDefinition): SchedulingProfileDefinition {
  const candidate = structuredClone(definition)
  candidate.priorities = candidate.priorities.map(criterion => {
    if (criterion.code === 'urgency') return { ...criterion, rank: 6, weight: 1 }
    if (criterion.code === 'seniority') return { ...criterion, rank: 3, weight: 10 }
    return criterion
  })
  return candidate
}

function simulation(sectionId: string, profileId: string, workOrderIds: string[]): CreateSimulation {
  return {
    schemaVersion: 1,
    sectionId,
    horizonSeconds: 7200,
    profileId,
    workOrderIds,
    label: 'Brouillon PRI-02',
    parameters: { seed: 42, threads: 1, timeBudgetSeconds: 5 },
    hypotheses: [],
  }
}

avecBase('PRI-02 · profiles PostgreSQL, publication et consommateurs', () => {
  it('publie une version immuable, rejeu et obsolescence sans modifier le brouillon', async () => {
    const monde = await world()
    const workOrderIds = [monde.urgentId, monde.olderId]
    const draft = await soumettreSimulationServeur(pool, {
      acteurId: monde.adminId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      commande: simulation(monde.sectionId, monde.profileId, workOrderIds),
      referenceDate: REFERENCE,
    })
    const before = await enTransaction(pool, client => lireEntreeSimulation(client, draft.inputId))
    const candidate = inverted(initialSchedulingProfile('PROFIL-PRI-02'))
    candidate.zones = { frozenUntilSeconds: 0, limitedUntilSeconds: 1 }
    const key = crypto.randomUUID()
    const publication = await publierProfil(pool, {
      sectionId: monde.sectionId,
      acteurId: monde.adminId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: key,
      baseProfileId: monde.profileId,
      reason: 'Inversion fictive urgence/ancienneté',
      profile: candidate,
      referenceDate: new Date(REFERENCE.getTime() + 1000),
    })
    expect(publication.rejoue).toBe(false)
    expect(publication.profile).toMatchObject({
      sectionId: monde.sectionId,
      version: 2,
      parentProfileId: monde.profileId,
      publishedBy: monde.adminId,
    })
    const replay = await publierProfil(pool, {
      sectionId: monde.sectionId,
      acteurId: monde.adminId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: key,
      baseProfileId: monde.profileId,
      reason: 'Inversion fictive urgence/ancienneté',
      profile: candidate,
      referenceDate: new Date(REFERENCE.getTime() + 1000),
    })
    expect(replay).toEqual({ profile: publication.profile, rejoue: true })
    await expect(publierProfil(pool, {
      sectionId: monde.sectionId,
      acteurId: monde.adminId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      baseProfileId: monde.profileId,
      reason: 'Base obsolète',
      profile: candidate,
    })).rejects.toThrowError(expect.objectContaining({ code: 'VERSION_STALE' }))
    await expect(pool.query('UPDATE scheduling_profile SET code = $2 WHERE id = $1', [monde.profileId, 'MODIFICATION'])).rejects.toThrow(/immuable/)
    await expect(pool.query('DELETE FROM scheduling_profile WHERE id = $1', [publication.profile.id])).rejects.toThrow(/immuable/)

    const after = await enTransaction(pool, client => lireEntreeSimulation(client, draft.inputId))
    expect(after?.payload).toEqual(before?.payload)
    expect(after?.businessFingerprint).toBe(before?.businessFingerprint)
    const audit = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_event WHERE action = 'profile.published' AND entity_id = $1",
      [publication.profile.id],
    )
    expect(audit.rows[0]!.n).toBe(1)
    const profiles = await listerProfils(pool, { sectionId: monde.sectionId, acteurId: monde.readerId })
    expect(profiles.map(item => item.version)).toEqual([1, 2])
  })

  it('aperçoit deux OF réels avec deux profils sans créer de photographie', async () => {
    const monde = await world()
    const workOrderIds: [string, string] = [monde.urgentId, monde.olderId]
    const before = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM simulation_input')
    const initial = await apercuProfil(pool, {
      sectionId: monde.sectionId,
      acteurId: monde.readerId,
      correlationId: crypto.randomUUID(),
      workOrderIds,
      profileId: monde.profileId,
      referenceDate: REFERENCE,
      horizonSeconds: 7200,
    })
    expect(initial.firstOrderId).toBe(monde.urgentId)
    expect(initial.orders).toHaveLength(2)
    expect(initial.departingCriteria.length).toBeGreaterThan(0)
    const candidate = inverted(initialSchedulingProfile('PROFIL-PRI-02'))
    candidate.zones = { frozenUntilSeconds: 0, limitedUntilSeconds: 1 }
    const invertedPreview = await apercuProfil(pool, {
      sectionId: monde.sectionId,
      acteurId: monde.readerId,
      correlationId: crypto.randomUUID(),
      workOrderIds,
      candidate,
      referenceDate: REFERENCE,
      horizonSeconds: 7200,
    })
    expect(invertedPreview.firstOrderId).toBe(monde.olderId)
    expect(invertedPreview.profileId).toBeNull()
    expect(invertedPreview.profileVersion).toBeNull()
    const after = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM simulation_input')
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n)
  })

  it('refuse la publication sans droit et ne livre qu’une version concurrente', async () => {
    const monde = await world()
    const candidate = initialSchedulingProfile('PROFIL-PRI-02')
    candidate.zones = { frozenUntilSeconds: 0, limitedUntilSeconds: 1 }
    const input = {
      sectionId: monde.sectionId,
      correlationId: crypto.randomUUID(),
      baseProfileId: monde.profileId,
      reason: 'Concurrence fictive',
      profile: candidate,
      referenceDate: REFERENCE,
    }
    await expect(publierProfil(pool, {
      ...input,
      acteurId: monde.readerId,
      cleIdempotence: crypto.randomUUID(),
    })).rejects.toThrowError(expect.objectContaining({ code: 'FORBIDDEN' }))
    const results = await Promise.allSettled([
      publierProfil(pool, { ...input, acteurId: monde.adminId, cleIdempotence: crypto.randomUUID() }),
      publierProfil(pool, { ...input, acteurId: monde.adminId, cleIdempotence: crypto.randomUUID(), correlationId: crypto.randomUUID() }),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
    const profiles = await listerProfils(pool, { sectionId: monde.sectionId, acteurId: monde.adminId })
    expect(profiles).toHaveLength(2)
  })

  it('contrôle les critères et les bornes aussi par le trigger PostgreSQL', async () => {
    const monde = await world()
    await expect(pool.query(
      `INSERT INTO scheduling_profile (
         section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
       ) VALUES ($1, 'INVALIDE', 1, $2, $3, 10, 10)`,
      [monde.sectionId, JSON.stringify(DEFAULT_PRIORITY_CRITERIA), JSON.stringify({ levels: DEFAULT_OBJECTIVE_LEVELS })],
    )).rejects.toThrow(/strictement ordonnées/)
    const duplicate = DEFAULT_PRIORITY_CRITERIA.map(criterion => ({ ...criterion }))
    duplicate[1] = { ...duplicate[0]! }
    await expect(pool.query(
      `INSERT INTO scheduling_profile (
         section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds
       ) VALUES ($1, 'DUPLICAT', 1, $2, $3, 0, 1)`,
      [monde.sectionId, JSON.stringify(duplicate), JSON.stringify({ levels: DEFAULT_OBJECTIVE_LEVELS })],
    )).rejects.toThrow(/dupliqués/)
  })
})
