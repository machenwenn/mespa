import { fingerprint, type VerificationViolation } from '@mespa/contracts'
import { verifierRecompositionOriginal, type PlanSegment } from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'
import { construirePhotographieDansTransaction, contexteDomainDepuisPhotographie, type PhotographieConstruite } from './photographie.js'
import {
  appendAudit,
  appendOutbox,
  controlerDroit,
  enregistrerRecu,
  insererSegmentActif,
  insererSegmentVersion,
  lireSegmentsActifs,
  relatif,
  tracerRefus,
  traduireErreurPg,
  versDto,
  verifierRecu,
  type SegmentCommande,
  type TraceRefus,
} from './planning.js'
import { invaliderSimulationsReference } from './simulations.js'
import { verrouillerPerimetreSections, type VersionVerrouillee } from './verrous.js'

export interface CommandePreviewRestaurationEngagement {
  versionId: string
  acteurId: string
  correlationId: string
  motif: string
}

export interface CommandeApplicationRestauration extends CommandePreviewRestaurationEngagement {
  cleIdempotence: string
  previewToken: string
  versionAttendue: number
}

export interface ResultatPreviewRestauration {
  previewToken: string
  targetVersion: number
  expectedVersion: number
  expiresAt: string
  modifications: number
  differences: {
    operationId: string
    orderId: string
    before: SegmentCommande[]
    after: SegmentCommande[]
  }[]
  segments: SegmentCommande[]
}

export interface ResultatApplicationRestauration {
  version: number
  restoredFromVersion: number
  correlationId: string
  rejoue: boolean
}

export interface OptionsRestauration {
  now?: () => Date
  previewTtlSeconds?: number
}

interface VersionRow {
  id: string
  section_id: string
  version: number
}

interface RestoreRow {
  id: string
  section_id: string
  target_version_id: string
  token: string
  actor_id: string
  plan_version_id: string
  plan_version_number: number
  target_fingerprint: string
  base_fingerprint: string
  summary_fingerprint: string
  reason: string
  reference_date: Date
  horizon_seconds: number
  summary: unknown
  expires_at: Date
  consumed_at: Date | null
  invalidated_at: Date | null
}

interface ResumeRestauration {
  targetVersionId: string
  targetVersionNumber: number
  planVersionId: string
  planVersionNumber: number
  profileId: string
  profileVersion: number
  referenceDate: string
  horizonSeconds: number
  reason: string
  targetFingerprint: string
  baseFingerprint: string
  differences: ResultatPreviewRestauration['differences']
  segmentsRecomposes: SegmentCommande[]
}

interface EtatRestauration {
  target: VersionRow
  current: VersionVerrouillee
  photo: PhotographieConstruite
  referenceDate: Date
  horizonSeconds: number
  segments: PlanSegment[]
  actifs: PlanSegment[]
  differences: ResultatPreviewRestauration['differences']
  violations: VerificationViolation[]
  resume: ResumeRestauration
}

const HORIZON_RESTAURATION = 30 * 24 * 3600

function maintenant(options: OptionsRestauration): Date {
  const value = (options.now ?? (() => new Date()))()
  if (!Number.isFinite(value.getTime())) throw new ErreurCommandePlanning('INVALID_CONTENT', 'horloge de restauration invalide')
  return value
}

function dureeValidite(options: OptionsRestauration): number {
  const value = options.previewTtlSeconds ?? 300
  if (!Number.isSafeInteger(value) || value < 1 || value > 3600) {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'durée de validité de restauration invalide')
  }
  return value
}

function motifValide(motif: string): string {
  const value = motif.trim()
  if (!value || value.length > 1000) throw new ErreurCommandePlanning('INVALID_CONTENT', 'motif de restauration invalide')
  return value
}

function triSegments(segments: PlanSegment[]): PlanSegment[] {
  return [...segments].sort((a, b) =>
    a.operationId.localeCompare(b.operationId) || a.start - b.start || a.end - b.end || a.slotId.localeCompare(b.slotId),
  )
}

function triDto(segments: SegmentCommande[]): SegmentCommande[] {
  return [...segments].sort((a, b) =>
    a.operationId.localeCompare(b.operationId) || a.startAt.localeCompare(b.startAt) || a.endAt.localeCompare(b.endAt) || a.slotId.localeCompare(b.slotId),
  )
}

async function lireVersion(client: PoolClient, versionId: string, forUpdate = false): Promise<VersionRow> {
  const result = await client.query<VersionRow>(
    `SELECT id, section_id, version FROM plan_version WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [versionId],
  )
  if (!result.rows[0]) throw new ErreurCommandePlanning('NOT_FOUND', 'version de planning introuvable')
  return result.rows[0]
}

async function sectionsRestauration(client: PoolClient, sectionId: string): Promise<string[]> {
  const result = await client.query<{ section_id: string }>(
    `WITH pools AS (
       SELECT wof.pool_id FROM work_order_operation_workforce wof
       JOIN operation_identity i ON i.id = wof.operation_id WHERE i.section_id = $1
       UNION
       SELECT wp.id FROM workforce_pool wp WHERE wp.section_id = $1
       UNION
       SELECT wps.pool_id FROM workforce_pool_section wps WHERE wps.section_id = $1
     )
     SELECT $1::uuid AS section_id
     UNION
     SELECT wp.section_id FROM workforce_pool wp JOIN pools p ON p.pool_id = wp.id
     UNION
     SELECT wps.section_id FROM workforce_pool_section wps JOIN pools p ON p.pool_id = wps.pool_id`,
    [sectionId],
  )
  return result.rows.map(row => row.section_id).sort()
}

async function construireEtatRestauration(
  client: PoolClient,
  target: VersionRow,
  current: VersionVerrouillee,
  acteurId: string,
  correlationId: string,
  motif: string,
  referenceDate: Date,
  horizonSeconds: number,
  now: Date,
): Promise<EtatRestauration> {
  const profile = await client.query<{ id: string; version: number }>(
    `SELECT id, version FROM scheduling_profile
     WHERE section_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
    [target.section_id],
  )
  if (!profile.rows[0]) throw new ErreurCommandePlanning('CONFLICT', 'aucun profil courant pour la restauration')
  const photo = await construirePhotographieDansTransaction(client, {
    sectionId: target.section_id,
    acteurId,
    correlationId,
    referenceDate,
    horizonSeconds,
    profileId: profile.rows[0].id,
    parameters: { seed: 0, threads: 1, timeBudgetSeconds: 1 },
    hypotheses: [],
    hypothesesCanonical: [],
  })
  const referenceMs = referenceDate.getTime()
  const targetRows = await client.query<{
    operation_id: string
    slot_id: string
    start_at: Date
    end_at: Date
    phases: PlanSegment['phases']
  }>(
    `SELECT operation_id, slot_id, start_at, end_at, phases
     FROM plan_segment WHERE version_id = $1 ORDER BY operation_id, start_at, slot_id`,
    [target.id],
  )
  const targetOperationCounts = new Map<string, number>()
  for (const row of targetRows.rows) {
    targetOperationCounts.set(row.operation_id, (targetOperationCounts.get(row.operation_id) ?? 0) + 1)
  }
  const operationPhases = new Map(photo.input.operations.map(operation => [operation.id, operation.phaseDurations]))
  const segments = triSegments(targetRows.rows.map(row => {
    const start = relatif(referenceMs, row.start_at)
    const end = relatif(referenceMs, row.end_at)
    const declared = operationPhases.get(row.operation_id)
    const declaredTotal = declared ? declared.setup + declared.startup + declared.run : null
    const phases = row.phases ?? (targetOperationCounts.get(row.operation_id) === 1 && declared && declaredTotal === end - start
      ? { ...declared, unallocated: 0 }
      : undefined)
    return {
      operationId: row.operation_id,
      slotId: row.slot_id,
      start,
      end,
      phases,
    }
  }))
  const actifs = triSegments(await lireSegmentsActifs(client, target.section_id, referenceMs))
  if ([...segments, ...actifs].some(segment => segment.start < 0 || segment.end > horizonSeconds)) {
    throw new ErreurCommandePlanning('CONFLICT', 'la restauration exige un horizon contenant tous les segments à comparer', [], { recoveryAction: 'recalculate' })
  }
  const operationIds = new Set(photo.input.operations.map(operation => operation.id))
  if (segments.some(segment => !operationIds.has(segment.operationId))) {
    throw new ErreurCommandePlanning('CONFLICT', 'la version cible contient une opération absente du référentiel vivant', [], { recoveryAction: 'recalculate' })
  }
  const contexte = contexteDomainDepuisPhotographie(photo.input, now)
  const external = contexte.segmentsActifs.filter(segment => contexte.externalOperationIds.has(segment.operationId))
  const selection = photo.input.workOrders.map(order => order.id).sort()
  const violations = verifierRecompositionOriginal(photo.input, selection, [...segments, ...external])
  const orderByOperation = new Map(photo.input.operations.map(operation => [operation.id, operation.orderId]))
  const operationIdsUnion = [...new Set([...actifs, ...segments].map(segment => segment.operationId))].sort()
  const differences = operationIdsUnion.flatMap(operationId => {
    const before = triDto(actifs.filter(segment => segment.operationId === operationId).map(segment => versDto(referenceMs, segment)))
    const after = triDto(segments.filter(segment => segment.operationId === operationId).map(segment => versDto(referenceMs, segment)))
    if (fingerprint(before) === fingerprint(after)) return []
    return [{
      operationId,
      orderId: orderByOperation.get(operationId) ?? '',
      before,
      after,
    }]
  })
  if (differences.some(difference => !difference.orderId)) {
    throw new ErreurCommandePlanning('CONFLICT', 'une opération comparée est hors du référentiel vivant', [], { recoveryAction: 'recalculate' })
  }
  const segmentsDto = triDto(segments.map(segment => versDto(referenceMs, segment)))
  const targetFingerprint = fingerprint({ versionId: target.id, version: target.version, segments: segmentsDto })
  const baseFingerprint = fingerprint({
    businessFingerprint: photo.businessFingerprint,
    parametersFingerprint: photo.parametersFingerprint,
  })
  const resume: ResumeRestauration = {
    targetVersionId: target.id,
    targetVersionNumber: target.version,
    planVersionId: current.id,
    planVersionNumber: current.version,
    profileId: profile.rows[0].id,
    profileVersion: profile.rows[0].version,
    referenceDate: referenceDate.toISOString(),
    horizonSeconds,
    reason: motif,
    targetFingerprint,
    baseFingerprint,
    differences,
    segmentsRecomposes: segmentsDto,
  }
  return {
    target,
    current,
    photo,
    referenceDate,
    horizonSeconds,
    segments,
    actifs,
    differences,
    violations,
    resume,
  }
}

function assurerEtatValide(etat: EtatRestauration): void {
  if (etat.violations.length > 0) {
    throw new ErreurCommandePlanning('CONFLICT', 'restauration refusée par les contraintes vivantes', etat.violations, {
      recoveryAction: 'restore-preview',
    })
  }
}

export async function previsualiserRestaurationEngagement(
  pool: Pool,
  c: CommandePreviewRestaurationEngagement,
  options: OptionsRestauration = {},
): Promise<ResultatPreviewRestauration> {
  const now = maintenant(options)
  const motif = motifValide(c.motif)
  const referenceDate = new Date(Math.floor(now.getTime() / 1000) * 1000)
  return enTransaction(pool, async client => {
    const initial = await lireVersion(client, c.versionId)
    await controlerDroit(client, c.acteurId, 'planning.restore', initial.section_id)
    const versions = await verrouillerPerimetreSections(client, await sectionsRestauration(client, initial.section_id))
    const current = versions.get(initial.section_id)
    if (!current) throw new ErreurCommandePlanning('NOT_FOUND', 'aucun plan engagé sur cette section')
    const target = await lireVersion(client, c.versionId, true)
    const etat = await construireEtatRestauration(
      client, target, current, c.acteurId, c.correlationId, motif, referenceDate, HORIZON_RESTAURATION, now,
    )
    assurerEtatValide(etat)
    const expiresAt = new Date(now.getTime() + dureeValidite(options) * 1000)
    const token = crypto.randomUUID()
    await client.query(
      `INSERT INTO plan_restore_preview (
         section_id, target_version_id, token, actor_id, plan_version_id, plan_version_number,
         target_fingerprint, base_fingerprint, summary_fingerprint, reason, reference_date,
         horizon_seconds, summary, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        target.section_id,
        target.id,
        token,
        c.acteurId,
        current.id,
        current.version,
        etat.resume.targetFingerprint,
        etat.resume.baseFingerprint,
        fingerprint(etat.resume),
        motif,
        referenceDate,
        HORIZON_RESTAURATION,
        JSON.stringify(etat.resume),
        expiresAt,
      ],
    )
    return {
      previewToken: token,
      targetVersion: target.version,
      expectedVersion: current.version,
      expiresAt: expiresAt.toISOString(),
      modifications: etat.differences.length,
      differences: etat.differences,
      segments: etat.resume.segmentsRecomposes,
    }
  })
}

export async function appliquerRestaurationEngagement(
  pool: Pool,
  c: CommandeApplicationRestauration,
  options: OptionsRestauration = {},
): Promise<ResultatApplicationRestauration> {
  const now = maintenant(options)
  const motif = motifValide(c.motif)
  if (!c.previewToken || !Number.isSafeInteger(c.versionAttendue) || c.versionAttendue < 0) {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'commande de restauration invalide')
  }
  const trace: TraceRefus = {
    acteurId: c.acteurId,
    action: 'plan.restored',
    entity: 'plan',
    entityId: c.versionId,
    scope: `version:${c.versionId}`,
    correlationId: c.correlationId,
  }
  try {
    return await enTransaction(pool, async client => {
      const initial = await lireVersion(client, c.versionId)
      await controlerDroit(client, c.acteurId, 'planning.restore', initial.section_id)
      const contenu = {
        versionId: c.versionId,
        previewToken: c.previewToken,
        motif,
        versionAttendue: c.versionAttendue,
      }
      const rejeu = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.restore', contenu)
      if (rejeu) return { ...(rejeu as Omit<ResultatApplicationRestauration, 'rejoue'>), rejoue: true }
      const versions = await verrouillerPerimetreSections(client, await sectionsRestauration(client, initial.section_id))
      const target = await lireVersion(client, c.versionId, true)
      await controlerDroit(client, c.acteurId, 'planning.restore', target.section_id)
      const rejeuApresVerrou = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.restore', contenu)
      if (rejeuApresVerrou) return { ...(rejeuApresVerrou as Omit<ResultatApplicationRestauration, 'rejoue'>), rejoue: true }
      const current = versions.get(target.section_id)
      if (!current) throw new ErreurCommandePlanning('NOT_FOUND', 'aucun plan engagé sur cette section')
      if (current.version !== c.versionAttendue) {
        throw new ErreurCommandePlanning('VERSION_STALE', `version HTTP attendue ${c.versionAttendue}, version courante ${current.version}`, [], { recoveryAction: 'restore-preview' })
      }
      const result = await client.query<RestoreRow>(
        'SELECT * FROM plan_restore_preview WHERE token = $1 AND target_version_id = $2 FOR UPDATE',
        [c.previewToken, c.versionId],
      )
      const jeton = result.rows[0]
      if (!jeton) throw new ErreurCommandePlanning('NOT_FOUND', 'jeton de restauration introuvable')
      if (jeton.actor_id !== c.acteurId) throw new ErreurCommandePlanning('FORBIDDEN', 'ce jeton appartient à un autre acteur')
      if (jeton.invalidated_at) throw new ErreurCommandePlanning('CONFLICT', 'le jeton de restauration a été invalidé', [], { recoveryAction: 'restore-preview' })
      if (jeton.consumed_at) throw new ErreurCommandePlanning('CONFLICT', 'le jeton de restauration a déjà été consommé', [], { recoveryAction: 'restore-preview' })
      if (jeton.expires_at.getTime() <= now.getTime()) {
        throw new ErreurCommandePlanning('PREVIEW_EXPIRED', 'la prévisualisation de restauration a expiré', [], { recoveryAction: 'restore-preview' })
      }
      if (jeton.reason !== motif) throw new ErreurCommandePlanning('CONFLICT', 'le motif diffère de la prévisualisation', [], { recoveryAction: 'restore-preview' })
      if (jeton.plan_version_id !== current.id || jeton.plan_version_number !== current.version) {
        throw new ErreurCommandePlanning('REVISION_STALE', 'la version courante a changé : nouvelle prévisualisation requise', [], { recoveryAction: 'restore-preview' })
      }
      const etat = await construireEtatRestauration(
        client, target, current, c.acteurId, c.correlationId, motif, jeton.reference_date, jeton.horizon_seconds, now,
      )
      if (jeton.base_fingerprint !== etat.resume.baseFingerprint) {
        throw new ErreurCommandePlanning('REVISION_STALE', 'les données vivantes ont changé depuis la prévisualisation', [], { recoveryAction: 'restore-preview' })
      }
      assurerEtatValide(etat)
      if (
        jeton.target_fingerprint !== etat.resume.targetFingerprint ||
        jeton.summary_fingerprint !== fingerprint(etat.resume)
      ) {
        throw new ErreurCommandePlanning('REVISION_STALE', 'la restauration ne correspond plus aux données vivantes', [], { recoveryAction: 'restore-preview' })
      }
      const referenceMs = etat.referenceDate.getTime()
      const nouvelleVersion = current.version + 1
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO plan_version (section_id, version, parent_version_id, source, actor_id, motive)
         VALUES ($1, $2, $3, 'manual', $4, $5) RETURNING id`,
        [target.section_id, nouvelleVersion, current.id, c.acteurId, motif],
      )
      const versionId = inserted.rows[0]!.id
      for (const segment of etat.segments) await insererSegmentVersion(client, versionId, referenceMs, segment)
      for (const difference of etat.differences) {
        await client.query(
          'INSERT INTO plan_change (version_id, operation_id, before_segments, after_segments) VALUES ($1, $2, $3, $4)',
          [versionId, difference.operationId, JSON.stringify(difference.before), JSON.stringify(difference.after)],
        )
      }
      await client.query('DELETE FROM plan_segment_active WHERE section_id = $1', [target.section_id])
      for (const segment of etat.segments) await insererSegmentActif(client, target.section_id, versionId, referenceMs, segment)
      const consumed = await client.query(
        `UPDATE plan_restore_preview SET consumed_at = $2
         WHERE id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`,
        [jeton.id, now],
      )
      if (consumed.rowCount !== 1) throw new ErreurCommandePlanning('CONFLICT', 'consommation concurrente du jeton de restauration')
      await appendAudit(client, {
        actorId: c.acteurId,
        action: 'plan.restored',
        entity: 'plan',
        entityId: target.section_id,
        scope: `section:${target.section_id}`,
        correlationId: c.correlationId,
        result: 'ok',
        motive: motif,
        payload: { restoredFromVersion: target.version, newVersion: nouvelleVersion },
      })
      await appendOutbox(client, target.section_id, 'plan.committed', {
        schemaVersion: 1,
        planVersion: nouvelleVersion,
        scope: 'section',
        sectionId: target.section_id,
        source: 'restore',
        restoredFromVersion: target.version,
      })
      await invaliderSimulationsReference(client, {
        sectionId: target.section_id,
        exceptSimulationId: null,
        planVersionId: versionId,
        acteurId: c.acteurId,
        correlationId: c.correlationId,
        now,
      })
      const resultat: ResultatApplicationRestauration = {
        version: nouvelleVersion,
        restoredFromVersion: target.version,
        correlationId: c.correlationId,
        rejoue: false,
      }
      await enregistrerRecu(client, c.acteurId, c.cleIdempotence, 'plan.restore', contenu, {
        version: resultat.version,
        restoredFromVersion: resultat.restoredFromVersion,
        correlationId: resultat.correlationId,
      })
      return resultat
    })
  } catch (erreur) {
    const traduit = traduireErreurPg(erreur)
    await tracerRefus(pool, trace, traduit)
    throw traduit
  }
}
