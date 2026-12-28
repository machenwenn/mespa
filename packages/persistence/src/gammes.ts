import {
  validerDefinitionGamme,
  type DefinitionGamme,
  type DiagnosticGamme,
  type EtapeGamme,
} from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'

export class ErreurGamme extends Error {
  readonly diagnostics: DiagnosticGamme[]

  constructor(message: string, diagnostics: DiagnosticGamme[] = []) {
    super(message)
    this.name = 'ErreurGamme'
    this.diagnostics = diagnostics
  }
}

export interface GammePubliee {
  articleId: string
  articleRevisionId: string
  routingId: string
  steps: { code: string; id: string }[]
}

export interface NouvelleGammePubliee extends DefinitionGamme {
  siteId: string
  articleCode: string
  revisionCode: string
  revisionVersion: number
  routingCode: string
  routingVersion: number
}

export async function creerArticle(client: PoolClient, siteId: string, code: string, unit: string): Promise<string> {
  const result = await client.query<{ id: string }>(
    'INSERT INTO article (site_id, code, unit) VALUES ($1, $2, $3) RETURNING id',
    [siteId, code, unit],
  )
  return result.rows[0]!.id
}

export async function creerRevisionArticle(
  client: PoolClient,
  articleId: string,
  code: string,
  version: number,
  validite: { validFrom?: Date; validTo?: Date } = {},
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO article_revision (article_id, code, version, valid_from, valid_to)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [articleId, code, version, validite.validFrom ?? null, validite.validTo ?? null],
  )
  return result.rows[0]!.id
}

async function insererEtapesGamme(
  client: PoolClient,
  routingId: string,
  inputSteps: EtapeGamme[],
): Promise<{ stepIds: Map<string, string>; steps: { code: string; id: string }[] }> {
  const stepIds = new Map<string, string>()
  const steps: { code: string; id: string }[] = []
  for (const step of inputSteps) {
    const stepResult = await client.query<{ id: string }>(
      `INSERT INTO routing_step (
         routing_id, code, position, quantity_reference, quantity_unit,
         raw_time_seconds, raw_time_unit, setup_seconds, startup_seconds,
         efficiency_ratio, efficiency_unit, interruptible, pause_rule, setup_key
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING id`,
      [
        routingId,
        step.code,
        step.position,
        step.quantityReference,
        step.quantityUnit,
        step.rawTimeSeconds,
        step.rawTimeUnit,
        step.setupSeconds,
        step.startupSeconds,
        step.efficiencyRatio,
        step.efficiencyUnit,
        step.interruptible,
        step.pauseRule,
        step.setupKey ?? null,
      ],
    )
    const stepId = stepResult.rows[0]!.id
    stepIds.set(step.code, stepId)
    steps.push({ code: step.code, id: stepId })
    for (const slotId of step.slotIds) {
      await client.query('INSERT INTO routing_step_slot (step_id, slot_id) VALUES ($1, $2)', [stepId, slotId])
    }
    for (const groupId of step.groupIds ?? []) {
      await client.query('INSERT INTO routing_step_group (step_id, group_id) VALUES ($1, $2)', [stepId, groupId])
    }
    for (const besoin of step.workforce) {
      await client.query(
        `INSERT INTO routing_step_workforce (step_id, pool_id, setup_count, startup_count, run_count)
         VALUES ($1, $2, $3, $4, $5)`,
        [stepId, besoin.poolId, besoin.setup, besoin.startup, besoin.run],
      )
    }
  }
  for (const step of inputSteps) {
    const stepId = stepIds.get(step.code)!
    for (const predecesseur of step.predecessors) {
      const predecessorStepId = stepIds.get(predecesseur.code)
      if (!predecessorStepId) {
        throw new ErreurGamme(`prédécesseur ${predecesseur.code} introuvable`, [{
          code: 'REFERENCE_UNKNOWN',
          stepCode: step.code,
          detail: `prédécesseur ${predecesseur.code} absent`,
        }])
      }
      await client.query(
        `INSERT INTO routing_step_predecessor (
           step_id, predecessor_step_id, routing_id, delay_seconds, delay_unit, max_delay_seconds
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [stepId, predecessorStepId, routingId, predecesseur.delaySeconds, predecesseur.delayUnit, predecesseur.maxDelaySeconds ?? null],
      )
    }
  }
  return { stepIds, steps }
}

async function figerSlotsGroupes(client: PoolClient, routingId: string, steps: EtapeGamme[]): Promise<void> {
  const stored = await client.query<{ id: string; code: string }>(
    'SELECT id, code FROM routing_step WHERE routing_id = $1',
    [routingId],
  )
  const stepIds = new Map(stored.rows.map(row => [row.code, row.id]))
  for (const step of steps) {
    const stepId = stepIds.get(step.code)
    if (!stepId) throw new ErreurGamme(`étape ${step.code} introuvable lors du figement`)
    for (const slotId of step.slotIds) {
      await client.query(
        'INSERT INTO routing_step_slot (step_id, slot_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [stepId, slotId],
      )
    }
  }
}

export async function publierGammeDansTransaction(
  client: PoolClient,
  articleRevisionId: string,
  input: { code: string; version: number; steps: EtapeGamme[] },
): Promise<GammePubliee> {
  const revisionResult = await client.query<{
    id: string
    article_id: string
    status: string
    unit: string
    valid_from: Date | null
    valid_to: Date | null
  }>(
    `SELECT ar.id, ar.article_id, ar.status, a.unit, ar.valid_from, ar.valid_to
     FROM article_revision ar JOIN article a ON a.id = ar.article_id
     WHERE ar.id = $1 FOR UPDATE OF ar`,
    [articleRevisionId],
  )
  const revision = revisionResult.rows[0]
  if (!revision) throw new ErreurGamme(`révision article ${articleRevisionId} introuvable`)
  if (revision.status !== 'DRAFT') throw new ErreurGamme(`révision article ${articleRevisionId} déjà publiée`)

  const definition: DefinitionGamme = {
    unit: revision.unit,
    validFrom: revision.valid_from ?? undefined,
    validTo: revision.valid_to ?? undefined,
    steps: input.steps,
  }
  const diagnostics = validerDefinitionGamme(definition)
  if (diagnostics.length > 0) {
    throw new ErreurGamme('gamme invalide', diagnostics)
  }

  const routingResult = await client.query<{ id: string }>(
    `INSERT INTO routing (article_revision_id, code, version)
     VALUES ($1, $2, $3) RETURNING id`,
    [articleRevisionId, input.code, input.version],
  )
  const routingId = routingResult.rows[0]!.id
  const { steps } = await insererEtapesGamme(client, routingId, input.steps)
  const expanded = await lireDefinitionGamme(client, routingId, { allowDraft: true })
  await figerSlotsGroupes(client, routingId, expanded.steps)

  await client.query(
    `UPDATE article_revision SET status = 'PUBLISHED' WHERE id = $1`,
    [articleRevisionId],
  )
  await client.query(
    `UPDATE routing SET status = 'PUBLISHED', published_at = now() WHERE id = $1`,
    [routingId],
  )
  return { articleId: revision.article_id, articleRevisionId, routingId, steps }
}

export async function creerGammePubliee(pool: Pool, input: NouvelleGammePubliee): Promise<GammePubliee> {
  return enTransaction(pool, async client => {
    const articleId = await creerArticle(client, input.siteId, input.articleCode, input.unit)
    const articleRevisionId = await creerRevisionArticle(
      client,
      articleId,
      input.revisionCode,
      input.revisionVersion,
      { validFrom: input.validFrom, validTo: input.validTo },
    )
    return publierGammeDansTransaction(client, articleRevisionId, {
      code: input.routingCode,
      version: input.routingVersion,
      steps: input.steps,
    })
  })
}

export async function creerBrouillonGammeDansTransaction(
  client: PoolClient,
  input: NouvelleGammePubliee,
): Promise<GammePubliee & { status: 'DRAFT'; lockVersion: number }> {
  const diagnostics = validerDefinitionGamme({
    unit: input.unit,
    validFrom: input.validFrom,
    validTo: input.validTo,
    steps: input.steps,
  })
  if (diagnostics.length > 0) throw new ErreurGamme('gamme invalide', diagnostics)
  const existing = await client.query<{ id: string; unit: string }>(
    'SELECT id, unit FROM article WHERE site_id = $1 AND code = $2 FOR UPDATE',
    [input.siteId, input.articleCode],
  )
  const articleId = existing.rows[0]?.id ?? await creerArticle(client, input.siteId, input.articleCode, input.unit)
  if (existing.rows[0] && existing.rows[0].unit !== input.unit) {
    throw new ErreurGamme('unité différente de celle de l’article existant', [{ code: 'UNIT_UNKNOWN', detail: 'unité article immuable' }])
  }
  const articleRevisionId = await creerRevisionArticle(client, articleId, input.revisionCode, input.revisionVersion, {
    validFrom: input.validFrom,
    validTo: input.validTo,
  })
  const routing = await client.query<{ id: string; lock_version: number }>(
    `INSERT INTO routing (article_revision_id, code, version)
     VALUES ($1, $2, $3) RETURNING id, lock_version`,
    [articleRevisionId, input.routingCode, input.routingVersion],
  )
  const routingId = routing.rows[0]!.id
  const { steps } = await insererEtapesGamme(client, routingId, input.steps)
  return {
    articleId,
    articleRevisionId,
    routingId,
    steps,
    status: 'DRAFT',
    lockVersion: routing.rows[0]!.lock_version,
  }
}

export async function publierBrouillonGammeDansTransaction(
  client: PoolClient,
  routingId: string,
  expectedVersion: number,
  at = new Date(),
): Promise<GammePubliee & { status: 'PUBLISHED'; lockVersion: number }> {
  const current = await client.query<{ lock_version: number; status: string; revision_status: string }>(
    `SELECT g.lock_version, g.status, ar.status AS revision_status
     FROM routing g JOIN article_revision ar ON ar.id = g.article_revision_id
     WHERE g.id = $1 FOR UPDATE OF g, ar`,
    [routingId],
  )
  const row = current.rows[0]
  if (!row) throw new ErreurGamme(`gamme ${routingId} introuvable`)
  if (row.lock_version !== expectedVersion) {
    throw new ErreurCommandePlanning('VERSION_STALE', `version attendue ${expectedVersion}, version courante ${row.lock_version}`)
  }
  if (row.status !== 'DRAFT' || row.revision_status !== 'DRAFT') {
    throw new ErreurGamme('seul un brouillon peut être publié')
  }
  const definition = await lireDefinitionGamme(client, routingId, { allowDraft: true })
  const diagnostics = validerDefinitionGamme({
    unit: definition.unit,
    steps: definition.steps,
    validFrom: undefined,
    validTo: undefined,
  })
  if (diagnostics.length > 0) throw new ErreurGamme('gamme invalide', diagnostics)
  await figerSlotsGroupes(client, routingId, definition.steps)
  await client.query("UPDATE article_revision SET status = 'PUBLISHED' WHERE id = $1", [definition.articleRevisionId])
  await client.query(
    `UPDATE routing SET status = 'PUBLISHED', published_at = $2, updated_at = $2
     WHERE id = $1`,
    [routingId, at],
  )
  const steps = await client.query<{ id: string; code: string }>(
    'SELECT id, code FROM routing_step WHERE routing_id = $1 ORDER BY position',
    [routingId],
  )
  return {
    articleId: (await client.query<{ article_id: string }>(
      'SELECT article_id FROM article_revision WHERE id = $1',
      [definition.articleRevisionId],
    )).rows[0]!.article_id,
    articleRevisionId: definition.articleRevisionId,
    routingId,
    steps: steps.rows.map(step => ({ code: step.code, id: step.id })),
    status: 'PUBLISHED',
    lockVersion: expectedVersion,
  }
}

interface EtapeGammeRow {
  id: string
  code: string
  position: number
  quantity_reference: string
  quantity_unit: string
  raw_time_seconds: string
  raw_time_unit: 'second'
  setup_seconds: string
  startup_seconds: string
  efficiency_ratio: string
  efficiency_unit: 'ratio'
  interruptible: boolean
  pause_rule: 'AUCUNE' | 'PAUSES_EXCLUES'
  setup_key: string | null
}

export async function lireDefinitionGamme(client: PoolClient, routingId: string, options: { allowDraft?: boolean } = {}): Promise<{
  routingId: string
  articleRevisionId: string
  revisionCode: string
  revisionVersion: number
  unit: string
  status: string
  revisionStatus: string
  lockVersion: number
  steps: EtapeGamme[]
}> {
  const routingResult = await client.query<{
    id: string
    article_revision_id: string
    revision_code: string
    revision_version: number
    status: string
    revision_status: string
    lock_version: number
    unit: string
  }>(
    `SELECT g.id, g.article_revision_id, ar.code AS revision_code, ar.version AS revision_version,
            g.status, ar.status AS revision_status, g.lock_version, a.unit
     FROM routing g
     JOIN article_revision ar ON ar.id = g.article_revision_id
     JOIN article a ON a.id = ar.article_id
     WHERE g.id = $1`,
    [routingId],
  )
  const routing = routingResult.rows[0]
  if (!routing) throw new ErreurGamme(`gamme ${routingId} introuvable`, [{ code: 'REFERENCE_UNKNOWN', detail: 'gamme absente' }])
  if (routing.status !== 'PUBLISHED' && !options.allowDraft) throw new ErreurGamme(`gamme ${routingId} non publiée`, [{ code: 'STEP_INCOMPLETE', detail: 'publication requise' }])

  const stepsResult = await client.query<EtapeGammeRow>(
    'SELECT * FROM routing_step WHERE routing_id = $1 ORDER BY position',
    [routingId],
  )
  const slotsResult = await client.query<{ step_id: string; slot_id: string }>(
    `SELECT alternatives.step_id, alternatives.slot_id FROM (
       SELECT rss.step_id, rss.slot_id FROM routing_step_slot rss
       JOIN routing_step rs ON rs.id = rss.step_id WHERE rs.routing_id = $1
       UNION
       SELECT rsg.step_id, rgs.slot_id FROM routing_step_group rsg
       JOIN routing_step rs ON rs.id = rsg.step_id
       JOIN resource_group_slot rgs ON rgs.group_id = rsg.group_id
       WHERE rs.routing_id = $1 AND $2 = 'DRAFT'
     ) alternatives ORDER BY alternatives.slot_id`,
    [routingId, routing.status],
  )
  const workforceResult = await client.query<{
    step_id: string
    pool_id: string
    setup_count: number
    startup_count: number
    run_count: number
  }>(
    `SELECT rsw.step_id, rsw.pool_id, rsw.setup_count, rsw.startup_count, rsw.run_count
     FROM routing_step_workforce rsw JOIN routing_step rs ON rs.id = rsw.step_id
     WHERE rs.routing_id = $1 ORDER BY rsw.pool_id`,
    [routingId],
  )
  const predecessorsResult = await client.query<{
    step_id: string
    predecessor_code: string
    delay_seconds: number
    delay_unit: 'second'
    max_delay_seconds: number | null
  }>(
    `SELECT rsp.step_id, predecessor.code AS predecessor_code, rsp.delay_seconds, rsp.delay_unit, rsp.max_delay_seconds
     FROM routing_step_predecessor rsp
     JOIN routing_step rs ON rs.id = rsp.step_id
     JOIN routing_step predecessor ON predecessor.id = rsp.predecessor_step_id
     WHERE rs.routing_id = $1 ORDER BY predecessor.position`,
    [routingId],
  )

  const steps = stepsResult.rows.map(row => ({
    code: row.code,
    position: row.position,
    quantityReference: Number(row.quantity_reference),
    quantityUnit: row.quantity_unit,
    rawTimeSeconds: Number(row.raw_time_seconds),
    rawTimeUnit: row.raw_time_unit,
    setupSeconds: Number(row.setup_seconds),
    startupSeconds: Number(row.startup_seconds),
    efficiencyRatio: Number(row.efficiency_ratio),
    efficiencyUnit: row.efficiency_unit,
    interruptible: row.interruptible,
    pauseRule: row.pause_rule,
    setupKey: row.setup_key ?? undefined,
    slotIds: slotsResult.rows.filter(slot => slot.step_id === row.id).map(slot => slot.slot_id),
    workforce: workforceResult.rows.filter(besoin => besoin.step_id === row.id).map(besoin => ({
      poolId: besoin.pool_id,
      setup: besoin.setup_count,
      startup: besoin.startup_count,
      run: besoin.run_count,
    })),
    predecessors: predecessorsResult.rows.filter(predecesseur => predecesseur.step_id === row.id).map(predecesseur => ({
      code: predecesseur.predecessor_code,
      delaySeconds: predecesseur.delay_seconds,
      delayUnit: predecesseur.delay_unit,
      maxDelaySeconds: predecesseur.max_delay_seconds ?? undefined,
    })),
  }))
  const diagnostics = validerDefinitionGamme({ unit: routing.unit, steps })
  if (diagnostics.length > 0) throw new ErreurGamme(`gamme ${routingId} incohérente`, diagnostics)
  return {
    routingId,
    articleRevisionId: routing.article_revision_id,
    revisionCode: routing.revision_code,
    revisionVersion: routing.revision_version,
    unit: routing.unit,
    status: routing.status,
    revisionStatus: routing.revision_status,
    lockVersion: routing.lock_version,
    steps,
  }
}
