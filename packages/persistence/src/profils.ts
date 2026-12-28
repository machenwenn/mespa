import {
  SchedulingProfileDefinition,
  type OrderExplanation,
  type ProfilePreviewView,
  type SchedulingProfileView,
} from '@mespa/contracts'
import {
  construireReference,
  evaluerPrioritesOrders,
  zoneTouchee,
  type OrderPriorityData,
  type PlanOperation,
} from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { enTransaction } from './db.js'
import { construirePhotographieDansTransaction, contexteDomainDepuisPhotographie } from './photographie.js'
import {
  appendAudit,
  controlerDroit,
  enregistrerRecu,
  ErreurCommandePlanning,
  tracerRefus,
  traduireErreurPg,
  verifierRecu,
  verrouillerSection,
} from './planning.js'

interface ProfileRow {
  id: string
  section_id: string
  code: string
  version: number
  priorities: unknown
  objective: unknown
  frozen_until_seconds: number
  limited_until_seconds: number
  parent_profile_id: string | null
  published_by: string | null
  published_at: Date | null
  publication_reason: string | null
  created_at: Date
}

const PROFILE_COLUMNS = `id, section_id, code, version, priorities, objective,
  frozen_until_seconds, limited_until_seconds, parent_profile_id, published_by,
  published_at, publication_reason, created_at`

function mapProfile(row: ProfileRow): SchedulingProfileView {
  return {
    id: row.id,
    sectionId: row.section_id,
    code: row.code,
    version: row.version,
    priorities: row.priorities as SchedulingProfileView['priorities'],
    objective: row.objective as SchedulingProfileView['objective'],
    zones: {
      frozenUntilSeconds: row.frozen_until_seconds,
      limitedUntilSeconds: row.limited_until_seconds,
    },
    parentProfileId: row.parent_profile_id,
    publishedBy: row.published_by,
    publishedAt: row.published_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  }
}

function definitionFromRow(row: ProfileRow): SchedulingProfileDefinition {
  return SchedulingProfileDefinition.parse({
    code: row.code,
    priorities: row.priorities,
    objective: row.objective,
    zones: {
      frozenUntilSeconds: row.frozen_until_seconds,
      limitedUntilSeconds: row.limited_until_seconds,
    },
  })
}

async function latestProfile(client: PoolClient, sectionId: string, forUpdate = false): Promise<ProfileRow | undefined> {
  const result = await client.query<ProfileRow>(
    `SELECT ${PROFILE_COLUMNS} FROM scheduling_profile
     WHERE section_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [sectionId],
  )
  return result.rows[0]
}

export async function listerProfils(
  pool: Pool,
  input: { sectionId: string; acteurId: string },
): Promise<SchedulingProfileView[]> {
  return enTransaction(pool, async client => {
    await controlerDroit(client, input.acteurId, 'aps.profile.read', input.sectionId)
    const result = await client.query<ProfileRow>(
      `SELECT ${PROFILE_COLUMNS} FROM scheduling_profile
       WHERE section_id = $1 ORDER BY created_at, id`,
      [input.sectionId],
    )
    return result.rows.map(mapProfile)
  }, { isolationLevel: 'REPEATABLE READ' })
}

export interface PublicationProfil {
  sectionId: string
  acteurId: string
  correlationId: string
  cleIdempotence: string
  baseProfileId: string
  reason: string
  profile: SchedulingProfileDefinition
  referenceDate?: Date
}

export async function publierProfil(
  pool: Pool,
  input: PublicationProfil,
): Promise<{ profile: SchedulingProfileView; rejoue: boolean }> {
  const trace = {
    acteurId: input.acteurId,
    action: 'profile.publish.refused',
    entity: 'scheduling_profile',
    entityId: input.baseProfileId,
    scope: `section:${input.sectionId}`,
    correlationId: input.correlationId,
  }
  try {
    return await enTransaction(pool, async client => {
      await controlerDroit(client, input.acteurId, 'aps.profile.publish', input.sectionId)
      const content = {
        sectionId: input.sectionId,
        baseProfileId: input.baseProfileId,
        reason: input.reason,
        profile: input.profile,
      }
      const receipt = await verifierRecu(client, input.acteurId, input.cleIdempotence, 'profile.publish', content)
      if (receipt) return { profile: receipt as SchedulingProfileView, rejoue: true }
      await verrouillerSection(client, input.sectionId)
      const current = await latestProfile(client, input.sectionId, true)
      if (!current) throw new ErreurCommandePlanning('NOT_FOUND', `aucun profil de base pour la section ${input.sectionId}`)
      if (current.id !== input.baseProfileId) {
        throw new ErreurCommandePlanning('VERSION_STALE', 'le profil de base n’est plus la dernière version de la section')
      }
      const publishedAt = input.referenceDate ?? new Date()
      if (!Number.isFinite(publishedAt.getTime())) throw new ErreurCommandePlanning('INVALID_CONTENT', 'horloge de publication invalide')
      const versionResult = await client.query<{ version: number }>(
        'SELECT COALESCE(MAX(version), 0) + 1 AS version FROM scheduling_profile WHERE section_id = $1 AND code = $2',
        [input.sectionId, input.profile.code],
      )
      const version = versionResult.rows[0]!.version
      const inserted = await client.query<ProfileRow>(
        `INSERT INTO scheduling_profile (
           section_id, code, version, priorities, objective, frozen_until_seconds, limited_until_seconds,
           parent_profile_id, published_by, published_at, publication_reason, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $10)
         RETURNING ${PROFILE_COLUMNS}`,
        [
          input.sectionId,
          input.profile.code,
          version,
          JSON.stringify(input.profile.priorities),
          JSON.stringify(input.profile.objective),
          input.profile.zones.frozenUntilSeconds,
          input.profile.zones.limitedUntilSeconds,
          input.baseProfileId,
          input.acteurId,
          publishedAt,
          input.reason,
        ],
      )
      const profile = mapProfile(inserted.rows[0]!)
      await appendAudit(client, {
        actorId: input.acteurId,
        action: 'profile.published',
        entity: 'scheduling_profile',
        entityId: profile.id,
        scope: `section:${input.sectionId}`,
        correlationId: input.correlationId,
        result: 'ok',
        motive: input.reason,
        payload: { code: profile.code, version: profile.version, parentProfileId: input.baseProfileId },
      })
      await enregistrerRecu(client, input.acteurId, input.cleIdempotence, 'profile.publish', content, profile)
      return { profile, rejoue: false }
    }, { isolationLevel: 'SERIALIZABLE' })
  } catch (error) {
    const translated = traduireErreurPg(error)
    await tracerRefus(pool, trace, translated)
    throw translated
  }
}

export interface ApercuProfil {
  sectionId: string
  acteurId: string
  correlationId: string
  workOrderIds: [string, string]
  profileId?: string
  candidate?: SchedulingProfileDefinition
  referenceDate: Date
  horizonSeconds?: number
}

function uniqueOperations(operations: PlanOperation[]): PlanOperation[] {
  return [...new Map(operations.map(operation => [operation.id, operation])).values()]
}

function previewFromPhotograph(
  input: Parameters<typeof contexteDomainDepuisPhotographie>[0],
  candidate: SchedulingProfileDefinition,
  metadata: { profileId: string | null; profileVersion: number | null },
  workOrderIds: [string, string],
  referenceDate: Date,
): ProfilePreviewView {
  const candidateInput = {
    ...input,
    sections: input.sections.map(section => ({
      ...section,
      priorities: candidate.priorities,
      zones: candidate.zones,
    })),
    parameters: { ...input.parameters, objective: candidate.objective },
  }
  const photograph = contexteDomainDepuisPhotographie(candidateInput)
  const referenceMs = referenceDate.getTime()
  const selected = new Set(workOrderIds)
  const hardOperations = photograph.contexte.operations.filter(operation => {
    const references = operation.referenceSegments ?? []
    return references.length > 0 && (!selected.has(operation.orderId) || operation.started || operation.locked || references.some(segment =>
      zoneTouchee(segment.start, segment.end, candidate.zones) === 'gelee',
    ))
  })
  const data: OrderPriorityData[] = []
  const references = new Map<string, { start?: number; end?: number }>()
  for (const order of candidateInput.workOrders.filter(order => selected.has(order.id))) {
    const own = photograph.contexte.operations.filter(operation => operation.orderId === order.id && operation.durationSeconds > 0)
    const ownIds = new Set(own.map(operation => operation.id))
    const result = construireReference({
      horizonSeconds: candidateInput.horizonSeconds,
      operations: uniqueOperations([...hardOperations, ...own]),
      slots: photograph.contexte.slots,
      workforcePools: photograph.contexte.workforcePools,
      zones: candidate.zones,
      nowSeconds: 0,
    })
    const segments = result.segments.filter(segment => ownIds.has(segment.operationId))
    const complete = ownIds.size > 0 && [...ownIds].every(operationId => segments.some(segment => segment.operationId === operationId))
    references.set(order.id, {
      start: segments.length > 0 ? Math.min(...segments.map(segment => segment.start)) : undefined,
      end: complete && segments.length > 0 ? Math.max(...segments.map(segment => segment.end)) : undefined,
    })
    data.push({
      id: order.id,
      started: own.some(operation => operation.started),
      locked: candidateInput.locks.some(lock => own.some(operation => operation.id === lock.operationId)),
      dueSeconds: order.dueDate ? (Date.parse(order.dueDate) - referenceMs) / 1000 : undefined,
      createdSeconds: (Date.parse(order.createdAt) - referenceMs) / 1000,
      referenceSeconds: 0,
      horizonSeconds: candidateInput.horizonSeconds,
      earliestFinishSeconds: complete && segments.length > 0 ? Math.max(...segments.map(segment => segment.end)) : undefined,
      urgency: {
        declared: order.urgency?.declared === true,
        validUntilSeconds: order.urgency?.validUntil ? (Date.parse(order.urgency.validUntil) - referenceMs) / 1000 : undefined,
        weight: order.urgency?.weight,
      },
    })
  }
  const explanations = evaluerPrioritesOrders(data, candidate.priorities)
  const orders = explanations.map(explanation => ({
    orderId: explanation.orderId,
    profileId: metadata.profileId,
    profileVersion: metadata.profileVersion,
    score: explanation.score,
    weight: explanation.weight,
    startingRank: explanation.startingRank,
    priorityClass: explanation.priorityClass,
    priorityClassRank: explanation.priorityClassRank,
    criteria: explanation.criteria,
    urgency: explanation.urgency,
    referenceStart: references.get(explanation.orderId)?.start,
    referenceEnd: references.get(explanation.orderId)?.end,
  })) as OrderExplanation[]
  const first = orders[0]!
  const second = orders[1]!
  const secondCriteria = new Map(second.criteria.map(criterion => [criterion.code, criterion]))
  const departingCriteria = first.criteria.flatMap(criterion => {
    const other = secondCriteria.get(criterion.code)
    if (!other || criterion.rawValue === other.rawValue) return []
    return [`${criterion.code} (rang ${criterion.rank}) : ${criterion.rawValue ?? 'absent'} vs ${other.rawValue ?? 'absent'} ${criterion.unit}`]
  })
  if (first.score !== second.score) departingCriteria.push(`score : ${first.score} vs ${second.score}`)
  if (departingCriteria.length === 0) departingCriteria.push(`UUID stable : ${first.orderId} vs ${second.orderId}`)
  return {
    schemaVersion: 1,
    sectionId: candidateInput.sections[0]!.id,
    profileId: metadata.profileId,
    profileVersion: metadata.profileVersion,
    referenceDate: referenceDate.toISOString(),
    orders,
    firstOrderId: first.orderId,
    secondOrderId: second.orderId,
    departingCriteria,
  }
}

export async function apercuProfil(pool: Pool, input: ApercuProfil): Promise<ProfilePreviewView> {
  if (new Set(input.workOrderIds).size !== 2) throw new ErreurCommandePlanning('INVALID_CONTENT', 'deux OF distincts sont requis')
  if ((input.profileId === undefined) === (input.candidate === undefined)) {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'un profil persisté ou candidat est requis')
  }
  return enTransaction(pool, async client => {
    await controlerDroit(client, input.acteurId, 'aps.profile.read', input.sectionId)
    const base = await latestProfile(client, input.sectionId)
    if (!base) throw new ErreurCommandePlanning('NOT_FOUND', `aucun profil pour la section ${input.sectionId}`)
    let candidate: SchedulingProfileDefinition
    let metadata: { profileId: string | null; profileVersion: number | null }
    if (input.profileId) {
      const result = await client.query<ProfileRow>(
        `SELECT ${PROFILE_COLUMNS} FROM scheduling_profile WHERE id = $1 AND section_id = $2`,
        [input.profileId, input.sectionId],
      )
      const row = result.rows[0]
      if (!row) throw new ErreurCommandePlanning('NOT_FOUND', `profil ${input.profileId} introuvable`)
      candidate = definitionFromRow(row)
      metadata = { profileId: row.id, profileVersion: row.version }
    } else {
      candidate = input.candidate!
      metadata = { profileId: null, profileVersion: null }
    }
    const photograph = await construirePhotographieDansTransaction(client, {
      sectionId: input.sectionId,
      acteurId: input.acteurId,
      correlationId: input.correlationId,
      referenceDate: input.referenceDate,
      horizonSeconds: input.horizonSeconds ?? 90 * 24 * 3600,
      profileId: base.id,
      workOrderIds: input.workOrderIds,
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 1 },
      hypotheses: [],
      inputId: crypto.randomUUID(),
    })
    return previewFromPhotograph(photograph.input, candidate, metadata, input.workOrderIds, input.referenceDate)
  }, { isolationLevel: 'REPEATABLE READ' })
}
