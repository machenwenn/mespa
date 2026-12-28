import {
  validerDefinitionGamme,
  type DefinitionGamme,
  type DiagnosticGamme,
  type EtapeGamme,
} from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { enTransaction } from './db.js'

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
  const stepIds = new Map<string, string>()
  const steps: { code: string; id: string }[] = []

  for (const step of input.steps) {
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
    for (const besoin of step.workforce) {
      await client.query(
        `INSERT INTO routing_step_workforce (step_id, pool_id, setup_count, startup_count, run_count)
         VALUES ($1, $2, $3, $4, $5)`,
        [stepId, besoin.poolId, besoin.setup, besoin.startup, besoin.run],
      )
    }
  }

  for (const step of input.steps) {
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

export async function lireDefinitionGamme(client: PoolClient, routingId: string): Promise<{
  routingId: string
  articleRevisionId: string
  revisionCode: string
  revisionVersion: number
  unit: string
  steps: EtapeGamme[]
}> {
  const routingResult = await client.query<{
    id: string
    article_revision_id: string
    revision_code: string
    revision_version: number
    status: string
    unit: string
  }>(
    `SELECT g.id, g.article_revision_id, ar.code AS revision_code, ar.version AS revision_version,
            g.status, a.unit
     FROM routing g
     JOIN article_revision ar ON ar.id = g.article_revision_id
     JOIN article a ON a.id = ar.article_id
     WHERE g.id = $1`,
    [routingId],
  )
  const routing = routingResult.rows[0]
  if (!routing) throw new ErreurGamme(`gamme ${routingId} introuvable`, [{ code: 'REFERENCE_UNKNOWN', detail: 'gamme absente' }])
  if (routing.status !== 'PUBLISHED') throw new ErreurGamme(`gamme ${routingId} non publiée`, [{ code: 'STEP_INCOMPLETE', detail: 'publication requise' }])

  const stepsResult = await client.query<EtapeGammeRow>(
    'SELECT * FROM routing_step WHERE routing_id = $1 ORDER BY position',
    [routingId],
  )
  const slotsResult = await client.query<{ step_id: string; slot_id: string }>(
    `SELECT rss.step_id, rss.slot_id FROM routing_step_slot rss
     JOIN routing_step rs ON rs.id = rss.step_id WHERE rs.routing_id = $1 ORDER BY rss.slot_id`,
    [routingId],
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
    steps,
  }
}
