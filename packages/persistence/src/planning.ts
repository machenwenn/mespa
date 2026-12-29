// Planning manuel sur PostgreSQL (MES-011) : déplacement strict, verrous, versionnage,
// audit et outbox. Chaque commande critique contrôle les droits, la version et les
// invariants côté serveur, dans une seule transaction (REQ-GANTT-003/005, cas TX-01).
// Le domaine reste pur : il reçoit un contexte explicite et une horloge.

import {
  createAuditEvent,
  type AuditEventInput,
} from '@mespa/application'
import { fingerprint } from '@mespa/contracts'
import {
  commanderAffectationInitiale,
  commanderDeplacement,
  previsualiserRestauration as verifierRestauration,
  repartirPhasesOperation,
  soustraireExceptions,
  validerPoseVerrou,
  validerRetraitVerrou,
  verifierPlan,
  type ContextePlanification,
  type PhaseSeconds,
  type PlanInput,
  type PlanSegment,
  type VerrouManuel,
  type Violation,
} from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { controlerDroitScope } from './autorisations.js'
import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'
import { diagnosticsOperationsNonEngageables } from './of.js'
import { verrouillerPerimetreSections } from './verrous.js'

export { ErreurCommandePlanning } from './erreurs.js'
export type { CodeErreurCommande } from './erreurs.js'

/** Segment échangé avec l'appelant : instants ISO 8601 avec décalage explicite. */
export interface SegmentCommande {
  operationId: string
  slotId: string
  startAt: string
  endAt: string
  phases?: PhaseSeconds
}

export interface SegmentEntree {
  operationId: string
  slotId: string
  startAt: Date
  endAt: Date
  phases?: PhaseSeconds
}

interface CommandeBase {
  sectionId: string
  acteurId: string
  correlationId: string
  cleIdempotence: string
  motif: string
}

export type ContextePlanningSource = ContextePlanification | ((client: PoolClient) => Promise<ContextePlanification>)

async function resoudreContexte(source: ContextePlanningSource, client: PoolClient): Promise<ContextePlanification> {
  return typeof source === 'function' ? source(client) : source
}

export interface TraceRefus {
  acteurId: string
  action: string
  entity: string
  entityId: string | null
  scope: string
  correlationId: string
}

// ---------------------------------------------------------------------------
// Conversions temps : secondes relatives à l'origine stable du contexte.
// ---------------------------------------------------------------------------

export function relatif(origineUtcMs: number, date: Date): number {
  const ms = date.getTime() - origineUtcMs
  if (ms % 1000 !== 0) {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'instants à la seconde entière exigés')
  }
  return ms / 1000
}

export function absolu(origineUtcMs: number, secondes: number): Date {
  return new Date(origineUtcMs + secondes * 1000)
}

export function segmentEntreeVersDomaine(origineUtcMs: number, segment: SegmentEntree): PlanSegment {
  return {
    operationId: segment.operationId,
    slotId: segment.slotId,
    start: relatif(origineUtcMs, segment.startAt),
    end: relatif(origineUtcMs, segment.endAt),
    phases: segment.phases,
  }
}

export function versDto(origineUtcMs: number, s: PlanSegment): SegmentCommande {
  return {
    operationId: s.operationId,
    slotId: s.slotId,
    startAt: absolu(origineUtcMs, s.start).toISOString(),
    endAt: absolu(origineUtcMs, s.end).toISOString(),
    phases: s.phases,
  }
}

export async function insererSegmentVersion(client: PoolClient, versionId: string, origineUtcMs: number, segment: PlanSegment): Promise<void> {
  await client.query(
    `INSERT INTO plan_segment (version_id, operation_id, slot_id, start_at, end_at, phases)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [versionId, segment.operationId, segment.slotId, absolu(origineUtcMs, segment.start), absolu(origineUtcMs, segment.end), segment.phases ? JSON.stringify(segment.phases) : null],
  )
}

export async function insererSegmentActif(client: PoolClient, sectionId: string, versionId: string, origineUtcMs: number, segment: PlanSegment): Promise<void> {
  await client.query(
    `INSERT INTO plan_segment_active (section_id, version_id, operation_id, slot_id, start_at, end_at, phases)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [sectionId, versionId, segment.operationId, segment.slotId, absolu(origineUtcMs, segment.start), absolu(origineUtcMs, segment.end), segment.phases ? JSON.stringify(segment.phases) : null],
  )
}

// ---------------------------------------------------------------------------
// Contrôles transverses : droits, verrous de sérialisation, idempotence, audit.
// ---------------------------------------------------------------------------

/** Droits par rôle et portée, refus par défaut (ADR 0010) : la portée demandée est la section. */
export async function controlerDroit(client: PoolClient, acteurId: string, permission: string, sectionId: string): Promise<void> {
  const section = await client.query('SELECT 1 FROM section WHERE id = $1', [sectionId])
  if (!section.rows[0]) throw new ErreurCommandePlanning('NOT_FOUND', `section ${sectionId} introuvable`)
  await controlerDroitScope(client, acteurId, permission, { kind: 'section', refId: sectionId })
}

/**
 * Verrous de sérialisation dans un ordre stable : la section d'abord, puis sa
 * dernière version. Tous les chemins d'écriture du planning prennent ces verrous
 * (REQ-GANTT-005), y compris les changements de calendrier et de personnel.
 */
export async function verrouillerSection(client: PoolClient, sectionId: string): Promise<{ id: string; version: number } | null> {
  const versions = await verrouillerPerimetreSections(client, [sectionId])
  return versions.get(sectionId) ?? null
}

/** Reçu d'idempotence : rejeu identique restitué, même clé avec contenu différent refusée. */
export async function verifierRecu(
  client: PoolClient,
  acteurId: string,
  cle: string,
  commande: string,
  contenu: unknown,
): Promise<unknown | null> {
  const r = await client.query<{ command: string; content_hash: string; result: unknown }>(
    'SELECT command, content_hash, result FROM command_receipt WHERE actor_id = $1 AND key = $2 FOR UPDATE',
    [acteurId, cle],
  )
  const existant = r.rows[0]
  if (!existant) return null
  if (existant.command !== commande || existant.content_hash !== fingerprint(contenu)) {
    throw new ErreurCommandePlanning('IDEMPOTENCY_CONFLICT', 'cette clé d\'idempotence a déjà servi pour un contenu différent')
  }
  return existant.result
}

export async function enregistrerRecu(
  client: PoolClient,
  acteurId: string,
  cle: string,
  commande: string,
  contenu: unknown,
  resultat: unknown,
): Promise<void> {
  await client.query(
    `INSERT INTO command_receipt (actor_id, key, command, content_hash, result)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [acteurId, cle, commande, fingerprint(contenu), JSON.stringify(resultat)],
  )
}

export async function appendAudit(client: PoolClient, event: AuditEventInput): Promise<void> {
  const valide = createAuditEvent(event)
  await client.query(
    `INSERT INTO audit_event (actor_id, action, entity, entity_id, scope, correlation_id, result, motive, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      valide.actorId,
      valide.action,
      valide.entity,
      valide.entityId ?? null,
      valide.scope,
      valide.correlationId,
      valide.result,
      valide.motive,
      JSON.stringify(valide.payload),
    ],
  )
}

/** Outbox transactionnelle (REQ-SSE-001) : émise dans la même transaction que l'écriture. */
export async function appendOutbox(client: PoolClient, sectionId: string, typeEvenement: string, payload: unknown): Promise<void> {
  await client.query(
    'INSERT INTO outbox_message (section_id, event_type, schema_version, payload) VALUES ($1, $2, $3, $4)',
    [sectionId, typeEvenement, 1, JSON.stringify(payload)],
  )
}

/** Traduit les erreurs PostgreSQL de concurrence en erreurs de commande stables. */
export function traduireErreurPg(erreur: unknown): unknown {
  if (erreur instanceof ErreurCommandePlanning) return erreur
  const code = (erreur as { code?: string } | null)?.code
  if (code === '23P01') {
    return new ErreurCommandePlanning('CONFLICT', 'chevauchement interdit sur la projection active : réservation concurrente')
  }
  if (code === '40001') {
    return new ErreurCommandePlanning('CONFLICT', 'échec de sérialisation : nouvelle tentative requise')
  }
  if (code === '40P01') {
    return new ErreurCommandePlanning('CONFLICT', 'interblocage détecté : nouvelle tentative requise')
  }
  if (code === '23505') {
    return new ErreurCommandePlanning('CONFLICT', 'contrainte d\'unicité violée : écriture concurrente')
  }
  return erreur
}

/** Trace du refus hors de la transaction annulée (REQ-GANTT-005) ; ne masque jamais l'erreur d'origine. */
export async function tracerRefus(pool: Pool, trace: TraceRefus, erreur: unknown): Promise<void> {
  const result = erreur instanceof ErreurCommandePlanning ? 'refused' : 'error'
  const motive = erreur instanceof Error ? erreur.message : 'erreur inconnue'
  try {
    await enTransaction(pool, client =>
      appendAudit(client, {
        actorId: trace.acteurId,
        action: trace.action,
        entity: trace.entity,
        entityId: trace.entityId,
        scope: trace.scope,
        correlationId: trace.correlationId,
        result,
        motive,
        payload: {},
      }),
    )
  } catch {
    // Acteur inconnu ou base indisponible : l'erreur d'origine reste celle servie.
  }
}

async function executerCommande<T>(pool: Pool, trace: TraceRefus, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  try {
    return await enTransaction(pool, fn)
  } catch (erreur) {
    const traduit = traduireErreurPg(erreur)
    await tracerRefus(pool, trace, traduit)
    throw traduit
  }
}

// ---------------------------------------------------------------------------
// Lectures de l'état engagé.
// ---------------------------------------------------------------------------

export async function lireSegmentsActifs(client: PoolClient, sectionId: string, origineUtcMs: number): Promise<PlanSegment[]> {
  const r = await client.query<{ operation_id: string; slot_id: string; start_at: Date; end_at: Date; phases: PhaseSeconds | null }>(
    `SELECT operation_id, slot_id, start_at, end_at, phases
     FROM plan_segment_active WHERE section_id = $1 ORDER BY start_at`,
    [sectionId],
  )
  return r.rows.map(row => ({
    operationId: row.operation_id,
    slotId: row.slot_id,
    start: relatif(origineUtcMs, row.start_at),
    end: relatif(origineUtcMs, row.end_at),
    phases: row.phases ?? undefined,
  }))
}

async function lireSegmentsVersion(client: PoolClient, versionId: string, origineUtcMs: number): Promise<PlanSegment[]> {
  const r = await client.query<{ operation_id: string; slot_id: string; start_at: Date; end_at: Date; phases: PhaseSeconds | null }>(
    `SELECT operation_id, slot_id, start_at, end_at, phases
     FROM plan_segment WHERE version_id = $1 ORDER BY start_at`,
    [versionId],
  )
  return r.rows.map(row => ({
    operationId: row.operation_id,
    slotId: row.slot_id,
    start: relatif(origineUtcMs, row.start_at),
    end: relatif(origineUtcMs, row.end_at),
    phases: row.phases ?? undefined,
  }))
}

export async function lireVerrousActifs(client: PoolClient, sectionId: string, origineUtcMs: number): Promise<VerrouManuel[]> {
  const r = await client.query<{
    id: string
    operation_id: string
    slot_id: string | null
    start_at: Date
    end_at: Date
    author_id: string
    motive: string
    created_at: Date
    version: number
  }>(
    `SELECT l.id, l.operation_id, l.slot_id, l.start_at, l.end_at, l.author_id, l.motive, l.created_at, v.version
     FROM manual_lock l JOIN plan_version v ON v.id = l.plan_version_id
     WHERE l.section_id = $1 AND l.removed_at IS NULL
     ORDER BY l.created_at`,
    [sectionId],
  )
  return r.rows.map(row => ({
    id: row.id,
    operationId: row.operation_id,
    slotId: row.slot_id ?? undefined,
    startSeconds: relatif(origineUtcMs, row.start_at),
    endSeconds: relatif(origineUtcMs, row.end_at),
    auteurId: row.author_id,
    motif: row.motive,
    version: row.version,
    // created_at est un horodatage base (millisecondes) : tronqué à la seconde.
    creeLeSeconds: Math.floor((row.created_at.getTime() - origineUtcMs) / 1000),
  }))
}

export interface ExceptionLue {
  slotId: string
  id: string
  kind: 'closure' | 'maintenance'
  startUtcMs: number
  endUtcMs: number
}

/**
 * Exceptions datées (fermetures et maintenances) chevauchantes, relues dans la
 * transaction : les exceptions priment sur le cycle (REQ-CAL-001) et un changement
 * de calendrier concurrent ayant pris le même verrou de section est visible ici.
 */
export async function lireExceptionsChevauchantes(
  client: PoolClient,
  slotIds: string[],
  debutUtcMs: number,
  finUtcMs: number,
): Promise<ExceptionLue[]> {
  if (slotIds.length === 0) return []
  const r = await client.query<{ slot_id: string; id: string; kind: string; start_at: Date; end_at: Date }>(
    `SELECT DISTINCT s.id AS slot_id, e.id, e.kind, e.start_at, e.end_at
     FROM calendar_exception e
     JOIN calendar_assignment a ON a.calendar_id = e.calendar_id
     JOIN resource r ON r.id = a.resource_id
     JOIN resource_slot s ON s.resource_id = r.id
     WHERE s.id = ANY($1::uuid[])
       AND a.from_at < $3 AND a.to_at > $2
       AND e.start_at < $3 AND e.end_at > $2`,
    [slotIds, new Date(debutUtcMs), new Date(finUtcMs)],
  )
  return r.rows.map(row => ({
    slotId: row.slot_id,
    id: row.id,
    kind: row.kind as 'closure' | 'maintenance',
    startUtcMs: row.start_at.getTime(),
    endUtcMs: row.end_at.getTime(),
  }))
}

/** Contexte domaine net : fenêtres ouvertes moins les exceptions, verrous mappés sur les opérations. */
export function preparerContexte(
  contexte: ContextePlanification,
  exceptions: ExceptionLue[],
  verrous: VerrouManuel[],
): ContextePlanification {
  const fromMs = contexte.origineUtcMs
  const toMs = contexte.origineUtcMs + contexte.horizonSeconds * 1000
  const slots = contexte.slots.map(slot => {
    const propres = exceptions.filter(e => e.slotId === slot.id)
    const ouvertes = slot.windows.map(w => ({
      startUtcMs: fromMs + w.start * 1000,
      endUtcMs: fromMs + w.end * 1000,
    }))
    const nettes = soustraireExceptions(ouvertes, propres, fromMs, toMs)
    return {
      id: slot.id,
      windows: nettes.map(w => ({ start: (w.startUtcMs - fromMs) / 1000, end: (w.endUtcMs - fromMs) / 1000 })),
    }
  })
  const operations = contexte.operations.map(o => {
    const verrou = verrous.find(v => v.operationId === o.id)
    return verrou ? { ...o, locked: { slotId: verrou.slotId, start: verrou.startSeconds, end: verrou.endSeconds } } : o
  })
  return { ...contexte, slots, operations }
}

function construireInput(contexte: ContextePlanification, segments: PlanSegment[]): PlanInput {
  return {
    horizonSeconds: contexte.horizonSeconds,
    operations: contexte.operations,
    slots: contexte.slots,
    setupRules: contexte.setupRules,
    segments,
    workforcePools: contexte.workforcePools,
    zones: contexte.zones,
    nowSeconds: contexte.nowSeconds,
  }
}

export async function controlerOperationsEngageables(
  client: PoolClient,
  operationIds: string[],
  workOrderIds: string[] = [],
): Promise<void> {
  const diagnostics = await diagnosticsOperationsNonEngageables(client, [...new Set(operationIds)], [...new Set(workOrderIds)])
  if (diagnostics.length > 0) {
    throw new ErreurCommandePlanning(
      'CONFLICT',
      'engagement refusé : opération ou gamme incomplète',
      diagnostics.map(diagnostic => ({
        code: 'UNESTIMATED_OPERATION',
        operationId: diagnostic.operationId,
        detail: `${diagnostic.code} : ${diagnostic.detail}`,
      })),
    )
  }
}

// ---------------------------------------------------------------------------
// Commandes.
// ---------------------------------------------------------------------------

export interface CommandeEngagementInitial extends CommandeBase {
  segments: SegmentEntree[]
  contexte: ContextePlanification
}

/**
 * Premier engagement d'une section (version 1, source manuelle). L'affectation
 * initiale est une commande distincte du déplacement (REQ-GANTT-001) : explicite
 * et confirmée, elle est seule autorisée en zone gelée (REQ-GANTT-004).
 */
export async function engagerVersionInitiale(pool: Pool, c: CommandeEngagementInitial): Promise<{ version: number }> {
  const trace: TraceRefus = {
    acteurId: c.acteurId,
    action: 'plan.committed',
    entity: 'plan',
    entityId: c.sectionId,
    scope: `section:${c.sectionId}`,
    correlationId: c.correlationId,
  }
  return executerCommande(pool, trace, async client => {
    const contenu = {
      sectionId: c.sectionId,
      motif: c.motif,
      segments: c.segments
        .map(s => ({ operationId: s.operationId, slotId: s.slotId, startAt: s.startAt.toISOString(), endAt: s.endAt.toISOString(), phases: s.phases }))
        .sort((a, b) => a.startAt.localeCompare(b.startAt)),
    }
    const rejeu = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.init', contenu)
    if (rejeu) return rejeu as { version: number }

    await controlerDroit(client, c.acteurId, 'planning.move', c.sectionId)
    const courante = await verrouillerSection(client, c.sectionId)
    // Re-contrôle après acquisition des verrous : une commande identique qui a
    // committed pendant l'attente restitution son résultat initial (idempotence).
    const rejeuApresVerrou = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.init', contenu)
    if (rejeuApresVerrou) return rejeuApresVerrou as { version: number }
    if (courante) throw new ErreurCommandePlanning('CONFLICT', 'un plan est déjà engagé sur cette section')

    const origine = c.contexte.origineUtcMs
    const segmentsInitiaux = c.segments.map(segment => segmentEntreeVersDomaine(origine, segment))
    const segmentsParOperation = new Map<string, PlanSegment[]>()
    for (const segment of segmentsInitiaux) {
      const segments = segmentsParOperation.get(segment.operationId) ?? []
      segments.push(segment)
      segmentsParOperation.set(segment.operationId, segments)
    }
    const segments = [...segmentsParOperation.values()].flatMap(segmentsOperation => {
      const operation = c.contexte.operations.find(candidate => candidate.id === segmentsOperation[0]!.operationId)
      if (!operation) return segmentsOperation
      const reparti = repartirPhasesOperation(operation, segmentsOperation)
      if (!reparti.ok) throw new ErreurCommandePlanning('INVALID_CONTENT', reparti.reason)
      return reparti.segments
    })
    await controlerOperationsEngageables(client, segments.map(segment => segment.operationId))
    const slotIds = [...new Set(segments.map(s => s.slotId))]
    const exceptions = await lireExceptionsChevauchantes(client, slotIds, origine, origine + c.contexte.horizonSeconds * 1000)
    const contexte = preparerContexte(c.contexte, exceptions, [])
    // Affectation initiale explicite et confirmée : le gel ne s'y oppose pas.
    const violations = verifierPlan(construireInput(contexte, segments)).violations.filter(v => v.code !== 'FROZEN_WINDOW')
    if (violations.length > 0) {
      throw new ErreurCommandePlanning('CONFLICT', 'engagement initial refusé par les contraintes du plan', violations)
    }

    const v = await client.query<{ id: string }>(
      `INSERT INTO plan_version (section_id, version, parent_version_id, source, actor_id, motive)
       VALUES ($1, 1, NULL, 'manual', $2, $3) RETURNING id`,
      [c.sectionId, c.acteurId, c.motif],
    )
    const versionId = v.rows[0]!.id
    for (const segment of segments) {
      await insererSegmentVersion(client, versionId, origine, segment)
      await insererSegmentActif(client, c.sectionId, versionId, origine, segment)
    }
    await appendAudit(client, {
      actorId: c.acteurId,
      action: 'plan.committed',
      entity: 'plan',
      entityId: c.sectionId,
      scope: `section:${c.sectionId}`,
      correlationId: c.correlationId,
      result: 'ok',
      motive: c.motif,
      payload: { version: 1 },
    })
    await appendOutbox(client, c.sectionId, 'plan.committed', {
      schemaVersion: 1,
      planVersion: 1,
      scope: 'section',
      sectionId: c.sectionId,
    })
    const resultat = { version: 1 }
    await enregistrerRecu(client, c.acteurId, c.cleIdempotence, 'plan.init', contenu, resultat)
    return resultat
  })
}

export interface CommandeDeplacement extends CommandeBase {
  operationId: string
  nouveauDebut: Date
  versionAttendue: number
  /** Option explicite : poser un verrou dans la même transaction (REQ-GANTT-003). */
  verrou?: { motif: string } | null
  contexte: ContextePlanningSource
}

export interface ResultatDeplacement {
  version: number
  segments: SegmentCommande[]
  correlationId: string
  deltaSeconds?: number
  rejoue: boolean
}

/**
 * Déplacement manuel (REQ-GANTT-003, cas GNT-01 et TX-01). Une seule transaction :
 * reçu d'idempotence, droits, verrous de section et de version, relecture de l'état
 * engagé et des exceptions datées, commande du domaine, nouvelle version, projection
 * active, verrou optionnel, audit, outbox et reçu. Au premier conflit, tout est annulé.
 */
export async function deplacerOperation(pool: Pool, c: CommandeDeplacement): Promise<ResultatDeplacement> {
  const trace: TraceRefus = {
    acteurId: c.acteurId,
    action: 'plan.moved',
    entity: 'plan',
    entityId: c.sectionId,
    scope: `section:${c.sectionId}`,
    correlationId: c.correlationId,
  }
  return executerCommande(pool, trace, async client => {
    const contenu = {
      sectionId: c.sectionId,
      operationId: c.operationId,
      nouveauDebut: c.nouveauDebut.toISOString(),
      versionAttendue: c.versionAttendue,
      verrou: c.verrou ? { motif: c.verrou.motif } : null,
      motif: c.motif,
    }
    const rejeu = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.move', contenu)
    if (rejeu) return { ...(rejeu as Omit<ResultatDeplacement, 'rejoue'>), rejoue: true }

    await controlerDroit(client, c.acteurId, 'planning.move', c.sectionId)
    if (c.verrou) await controlerDroit(client, c.acteurId, 'planning.lock', c.sectionId)

    const courante = await verrouillerSection(client, c.sectionId)
    if (!courante) throw new ErreurCommandePlanning('NOT_FOUND', 'aucun plan engagé sur cette section')
    // Re-contrôle après acquisition des verrous : rejeu d'une commande identique
    // committed pendant l'attente, avant tout contrôle de version.
    const rejeuApresVerrou = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.move', contenu)
    if (rejeuApresVerrou) return { ...(rejeuApresVerrou as Omit<ResultatDeplacement, 'rejoue'>), rejoue: true }
    if (courante.version !== c.versionAttendue) {
      throw new ErreurCommandePlanning(
        'VERSION_STALE',
        `version attendue ${c.versionAttendue}, version courante ${courante.version}`,
      )
    }

    const source = await resoudreContexte(c.contexte, client)
    const origine = source.origineUtcMs
    const actifs = await lireSegmentsActifs(client, c.sectionId, origine)
    const verrous = await lireVerrousActifs(client, c.sectionId, origine)
    const slotIds = [...new Set(actifs.map(s => s.slotId))]
    const exceptions = await lireExceptionsChevauchantes(client, slotIds, origine, origine + source.horizonSeconds * 1000)
    const contexte = preparerContexte(source, exceptions, verrous)

    const resultat = commanderDeplacement(contexte, actifs, c.operationId, relatif(origine, c.nouveauDebut))
    if (!resultat.ok) {
      throw new ErreurCommandePlanning('CONFLICT', 'déplacement refusé par les contraintes du plan', resultat.violations)
    }

    const nouvelleVersion = courante.version + 1
    const v = await client.query<{ id: string }>(
      `INSERT INTO plan_version (section_id, version, parent_version_id, source, actor_id, motive)
       VALUES ($1, $2, $3, 'manual', $4, $5) RETURNING id`,
      [c.sectionId, nouvelleVersion, courante.id, c.acteurId, c.motif],
    )
    const versionId = v.rows[0]!.id
    for (const segment of resultat.segments) {
      await insererSegmentVersion(client, versionId, origine, segment)
    }
    const avant = actifs.filter(s => s.operationId === c.operationId).map(s => versDto(origine, s))
    const apres = resultat.segments.filter(s => s.operationId === c.operationId).map(s => versDto(origine, s))
    await client.query(
      'INSERT INTO plan_change (version_id, operation_id, before_segments, after_segments) VALUES ($1, $2, $3, $4)',
      [versionId, c.operationId, JSON.stringify(avant), JSON.stringify(apres)],
    )

    // Projection active remplacée dans la même transaction ; la contrainte
    // d'exclusion interdit tout chevauchement, même sur un créneau vide (TX-01).
    await client.query('DELETE FROM plan_segment_active WHERE section_id = $1', [c.sectionId])
    for (const segment of resultat.segments) {
      await insererSegmentActif(client, c.sectionId, versionId, origine, segment)
    }

    let verrouId: string | null = null
    if (c.verrou) {
      const pose = validerPoseVerrou(contexte, resultat.segments, verrous, c.operationId, c.verrou.motif)
      if (!pose.ok) throw new ErreurCommandePlanning('CONFLICT', pose.reason)
      const lock = await client.query<{ id: string }>(
        `INSERT INTO manual_lock (section_id, operation_id, slot_id, start_at, end_at, author_id, motive, plan_version_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          c.sectionId,
          c.operationId,
          pose.perimetre.slotId ?? null,
          absolu(origine, pose.perimetre.startSeconds),
          absolu(origine, pose.perimetre.endSeconds),
          c.acteurId,
          c.verrou.motif,
          versionId,
        ],
      )
      verrouId = lock.rows[0]!.id
      await appendAudit(client, {
        actorId: c.acteurId,
        action: 'lock.added',
        entity: 'lock',
        entityId: verrouId,
        scope: `section:${c.sectionId}`,
        correlationId: c.correlationId,
        result: 'ok',
        motive: c.verrou.motif,
        payload: { operationId: c.operationId, version: nouvelleVersion },
      })
      await appendOutbox(client, c.sectionId, 'lock.changed', {
        schemaVersion: 1,
        planVersion: nouvelleVersion,
        scope: 'section',
        operationId: c.operationId,
        lockId: verrouId,
        action: 'added',
      })
    }

    await appendAudit(client, {
      actorId: c.acteurId,
      action: 'plan.moved',
      entity: 'plan',
      entityId: c.sectionId,
      scope: `section:${c.sectionId}`,
      correlationId: c.correlationId,
      result: 'ok',
      motive: c.motif,
      payload: { operationId: c.operationId, deltaSeconds: resultat.deltaSeconds, version: nouvelleVersion },
    })
    await appendOutbox(client, c.sectionId, 'plan.committed', {
      schemaVersion: 1,
      planVersion: nouvelleVersion,
      scope: 'section',
      sectionId: c.sectionId,
    })

    const dto: ResultatDeplacement = {
      version: nouvelleVersion,
      segments: resultat.segments.map(s => versDto(origine, s)),
      correlationId: c.correlationId,
      deltaSeconds: resultat.deltaSeconds,
      rejoue: false,
    }
    await enregistrerRecu(client, c.acteurId, c.cleIdempotence, 'plan.move', contenu, {
      version: dto.version,
      segments: dto.segments,
      correlationId: dto.correlationId,
      deltaSeconds: dto.deltaSeconds,
    })
    return dto
  })
}

export interface CommandeAffectationInitiale extends CommandeBase {
  operationId: string
  slotId: string
  nouveauDebut: Date
  versionAttendue: number
  verrou?: { motif: string } | null
  contexte: ContextePlanningSource
}

export async function affecterOperationInitiale(pool: Pool, c: CommandeAffectationInitiale): Promise<ResultatDeplacement> {
  const trace: TraceRefus = {
    acteurId: c.acteurId,
    action: 'plan.assigned',
    entity: 'plan',
    entityId: c.sectionId,
    scope: `section:${c.sectionId}`,
    correlationId: c.correlationId,
  }
  return executerCommande(pool, trace, async client => {
    const contenu = {
      sectionId: c.sectionId,
      operationId: c.operationId,
      slotId: c.slotId,
      nouveauDebut: c.nouveauDebut.toISOString(),
      versionAttendue: c.versionAttendue,
      verrou: c.verrou ? { motif: c.verrou.motif } : null,
      motif: c.motif,
    }
    const rejeu = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.assign', contenu)
    if (rejeu) return { ...(rejeu as Omit<ResultatDeplacement, 'rejoue'>), rejoue: true }
    await controlerDroit(client, c.acteurId, 'planning.move', c.sectionId)
    if (c.verrou) await controlerDroit(client, c.acteurId, 'planning.lock', c.sectionId)
    const courante = await verrouillerSection(client, c.sectionId)
    const rejeuApresVerrou = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.assign', contenu)
    if (rejeuApresVerrou) return { ...(rejeuApresVerrou as Omit<ResultatDeplacement, 'rejoue'>), rejoue: true }
    const versionCourante = courante?.version ?? 0
    if (versionCourante !== c.versionAttendue) {
      throw new ErreurCommandePlanning('VERSION_STALE', `version attendue ${c.versionAttendue}, version courante ${versionCourante}`)
    }
    const source = await resoudreContexte(c.contexte, client)
    const origine = source.origineUtcMs
    const actifs = await lireSegmentsActifs(client, c.sectionId, origine)
    const verrous = await lireVerrousActifs(client, c.sectionId, origine)
    await controlerOperationsEngageables(client, [c.operationId])
    const slotIds = [...new Set([...actifs.map(segment => segment.slotId), c.slotId])]
    const exceptions = await lireExceptionsChevauchantes(client, slotIds, origine, origine + source.horizonSeconds * 1000)
    const contexte = preparerContexte(source, exceptions, verrous)
    const resultat = commanderAffectationInitiale(
      contexte,
      actifs,
      c.operationId,
      c.slotId,
      relatif(origine, c.nouveauDebut),
    )
    if (!resultat.ok) {
      throw new ErreurCommandePlanning('CONFLICT', 'affectation initiale refusée par les contraintes du plan', resultat.violations, { recoveryAction: 'recalculate' })
    }
    const nouvelleVersion = versionCourante + 1
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO plan_version (section_id, version, parent_version_id, source, actor_id, motive)
       VALUES ($1, $2, $3, 'manual', $4, $5) RETURNING id`,
      [c.sectionId, nouvelleVersion, courante?.id ?? null, c.acteurId, c.motif],
    )
    const versionId = inserted.rows[0]!.id
    for (const segment of resultat.segments) {
      await insererSegmentVersion(client, versionId, origine, segment)
    }
    await client.query(
      'INSERT INTO plan_change (version_id, operation_id, before_segments, after_segments) VALUES ($1, $2, $3, $4)',
      [versionId, c.operationId, JSON.stringify([]), JSON.stringify([versDto(origine, resultat.created)])],
    )
    await client.query('DELETE FROM plan_segment_active WHERE section_id = $1', [c.sectionId])
    for (const segment of resultat.segments) {
      await insererSegmentActif(client, c.sectionId, versionId, origine, segment)
    }
    let verrouId: string | null = null
    if (c.verrou) {
      const pose = validerPoseVerrou(contexte, resultat.segments, verrous, c.operationId, c.verrou.motif)
      if (!pose.ok) throw new ErreurCommandePlanning('CONFLICT', pose.reason)
      const lock = await client.query<{ id: string }>(
        `INSERT INTO manual_lock (section_id, operation_id, slot_id, start_at, end_at, author_id, motive, plan_version_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [c.sectionId, c.operationId, pose.perimetre.slotId ?? null,
          absolu(origine, pose.perimetre.startSeconds), absolu(origine, pose.perimetre.endSeconds),
          c.acteurId, c.verrou.motif, versionId],
      )
      verrouId = lock.rows[0]!.id
      await appendAudit(client, {
        actorId: c.acteurId,
        action: 'lock.added',
        entity: 'lock',
        entityId: verrouId,
        scope: `section:${c.sectionId}`,
        correlationId: c.correlationId,
        result: 'ok',
        motive: c.verrou.motif,
        payload: { operationId: c.operationId, version: nouvelleVersion },
      })
      await appendOutbox(client, c.sectionId, 'lock.changed', {
        schemaVersion: 1,
        planVersion: nouvelleVersion,
        scope: 'section',
        operationId: c.operationId,
        lockId: verrouId,
        action: 'added',
      })
    }
    await appendAudit(client, {
      actorId: c.acteurId,
      action: 'plan.assigned',
      entity: 'plan',
      entityId: c.sectionId,
      scope: `section:${c.sectionId}`,
      correlationId: c.correlationId,
      result: 'ok',
      motive: c.motif,
      payload: { operationId: c.operationId, slotId: c.slotId, version: nouvelleVersion },
    })
    await appendOutbox(client, c.sectionId, 'plan.committed', {
      schemaVersion: 1,
      planVersion: nouvelleVersion,
      scope: 'section',
      sectionId: c.sectionId,
    })
    const dto: ResultatDeplacement = {
      version: nouvelleVersion,
      segments: resultat.segments.map(segment => versDto(origine, segment)),
      correlationId: c.correlationId,
      rejoue: false,
    }
    await enregistrerRecu(client, c.acteurId, c.cleIdempotence, 'plan.assign', contenu, {
      version: dto.version,
      segments: dto.segments,
      correlationId: dto.correlationId,
    })
    return dto
  })
}

export interface CommandeVerrou extends CommandeBase {
  operationId: string
  versionAttendue: number
  contexte: ContextePlanningSource
}

/**
 * Pose d'un verrou (REQ-GANTT-004) : auteur, horodatage, motif, périmètre et version
 * memorisés. Le verrou référence la version courante sans en créer de nouvelle.
 */
export async function poserVerrou(pool: Pool, c: CommandeVerrou): Promise<{ lockId: string; version: number; rejoue: boolean }> {
  const trace: TraceRefus = {
    acteurId: c.acteurId,
    action: 'lock.added',
    entity: 'lock',
    entityId: null,
    scope: `section:${c.sectionId}`,
    correlationId: c.correlationId,
  }
  return executerCommande(pool, trace, async client => {
    const contenu = { sectionId: c.sectionId, operationId: c.operationId, motif: c.motif, versionAttendue: c.versionAttendue }
    const rejeu = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.lock', contenu)
    if (rejeu) return { ...(rejeu as { lockId: string; version: number }), rejoue: true }

    await controlerDroit(client, c.acteurId, 'planning.lock', c.sectionId)
    const courante = await verrouillerSection(client, c.sectionId)
    if (!courante) throw new ErreurCommandePlanning('NOT_FOUND', 'aucun plan engagé sur cette section')
    const rejeuApresVerrou = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.lock', contenu)
    if (rejeuApresVerrou) return { ...(rejeuApresVerrou as { lockId: string; version: number }), rejoue: true }
    if (courante.version !== c.versionAttendue) {
      throw new ErreurCommandePlanning('VERSION_STALE', `version attendue ${c.versionAttendue}, version courante ${courante.version}`)
    }
    if (!c.motif.trim()) throw new ErreurCommandePlanning('INVALID_CONTENT', 'motif obligatoire pour poser un verrou')

    const source = await resoudreContexte(c.contexte, client)
    const origine = source.origineUtcMs
    const actifs = await lireSegmentsActifs(client, c.sectionId, origine)
    const verrous = await lireVerrousActifs(client, c.sectionId, origine)
    const pose = validerPoseVerrou(source, actifs, verrous, c.operationId, c.motif)
    if (!pose.ok) throw new ErreurCommandePlanning('CONFLICT', pose.reason)

    const lock = await client.query<{ id: string }>(
      `INSERT INTO manual_lock (section_id, operation_id, slot_id, start_at, end_at, author_id, motive, plan_version_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        c.sectionId,
        c.operationId,
        pose.perimetre.slotId ?? null,
        absolu(origine, pose.perimetre.startSeconds),
        absolu(origine, pose.perimetre.endSeconds),
        c.acteurId,
        c.motif,
        courante.id,
      ],
    )
    const lockId = lock.rows[0]!.id
    await appendAudit(client, {
      actorId: c.acteurId,
      action: 'lock.added',
      entity: 'lock',
      entityId: lockId,
      scope: `section:${c.sectionId}`,
      correlationId: c.correlationId,
      result: 'ok',
      motive: c.motif,
      payload: { operationId: c.operationId, version: courante.version },
    })
    await appendOutbox(client, c.sectionId, 'lock.changed', {
      schemaVersion: 1,
      planVersion: courante.version,
      scope: 'section',
      operationId: c.operationId,
      lockId,
      action: 'added',
    })
    const resultat = { lockId, version: courante.version, rejoue: false }
    await enregistrerRecu(client, c.acteurId, c.cleIdempotence, 'plan.lock', contenu, resultat)
    return resultat
  })
}

export interface CommandeRetraitVerrou {
  verrouId: string
  acteurId: string
  correlationId: string
  cleIdempotence: string
  motif: string
  versionAttendue?: number
}

/** Retrait d'un verrou par une personne habilitée, avec motif et audit (REQ-GANTT-004). */
export async function retirerVerrou(pool: Pool, c: CommandeRetraitVerrou): Promise<{ verrouId: string; sectionId: string }> {
  const trace: TraceRefus = {
    acteurId: c.acteurId,
    action: 'lock.removed',
    entity: 'lock',
    entityId: c.verrouId,
    scope: `verrou:${c.verrouId}`,
    correlationId: c.correlationId,
  }
  return executerCommande(pool, trace, async client => {
    const contenu = { verrouId: c.verrouId, motif: c.motif, versionAttendue: c.versionAttendue }
    const rejeu = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.lock.remove', contenu)
    if (rejeu) return rejeu as { verrouId: string; sectionId: string }

    const initial = await client.query<{ section_id: string }>(
      'SELECT section_id FROM manual_lock WHERE id = $1',
      [c.verrouId],
    )
    const sectionId = initial.rows[0]?.section_id
    if (!sectionId) throw new ErreurCommandePlanning('NOT_FOUND', `verrou ${c.verrouId} introuvable`)
    await controlerDroit(client, c.acteurId, 'planning.lock', sectionId)
    const courante = await verrouillerSection(client, sectionId)
    if (!courante) throw new ErreurCommandePlanning('NOT_FOUND', 'aucun plan engagé sur cette section')
    const rejeuApresVerrou = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'plan.lock.remove', contenu)
    if (rejeuApresVerrou) return rejeuApresVerrou as { verrouId: string; sectionId: string }
    if (c.versionAttendue !== undefined && courante.version !== c.versionAttendue) {
      throw new ErreurCommandePlanning('VERSION_STALE', `version attendue ${c.versionAttendue}, version courante ${courante.version}`)
    }

    const r = await client.query<{
      id: string
      section_id: string
      operation_id: string
      slot_id: string | null
      start_at: Date
      end_at: Date
      author_id: string
      motive: string
      created_at: Date
      removed_at: Date | null
      version: number
    }>(
      `SELECT l.id, l.section_id, l.operation_id, l.slot_id, l.start_at, l.end_at, l.author_id, l.motive,
              l.created_at, l.removed_at, v.version
       FROM manual_lock l JOIN plan_version v ON v.id = l.plan_version_id
       WHERE l.id = $1 FOR UPDATE OF l`,
      [c.verrouId],
    )
    const ligne = r.rows[0]
    if (!ligne) throw new ErreurCommandePlanning('NOT_FOUND', `verrou ${c.verrouId} introuvable`)
    if (ligne.removed_at) throw new ErreurCommandePlanning('CONFLICT', 'verrou déjà retiré')

    await controlerDroit(client, c.acteurId, 'planning.lock', ligne.section_id)
    if (!c.motif.trim()) throw new ErreurCommandePlanning('INVALID_CONTENT', 'motif obligatoire pour retirer un verrou')

    const verrou: VerrouManuel = {
      id: ligne.id,
      operationId: ligne.operation_id,
      slotId: ligne.slot_id ?? undefined,
      startSeconds: 0,
      endSeconds: 0,
      auteurId: ligne.author_id,
      motif: ligne.motive,
      version: ligne.version,
      creeLeSeconds: 0,
    }
    const validation = validerRetraitVerrou(verrou, c.motif)
    if (!validation.ok) throw new ErreurCommandePlanning('CONFLICT', validation.reason)

    await client.query(
      'UPDATE manual_lock SET removed_at = now(), removed_by = $2, removal_motive = $3 WHERE id = $1',
      [c.verrouId, c.acteurId, c.motif],
    )
    await appendAudit(client, {
      actorId: c.acteurId,
      action: 'lock.removed',
      entity: 'lock',
      entityId: c.verrouId,
      scope: `section:${ligne.section_id}`,
      correlationId: c.correlationId,
      result: 'ok',
      motive: c.motif,
      payload: { operationId: ligne.operation_id },
    })
    await appendOutbox(client, ligne.section_id, 'lock.changed', {
      schemaVersion: 1,
      planVersion: courante.version,
      scope: 'section',
      operationId: ligne.operation_id,
      lockId: c.verrouId,
      action: 'removed',
    })
    const resultat = { verrouId: c.verrouId, sectionId: ligne.section_id }
    await enregistrerRecu(client, c.acteurId, c.cleIdempotence, 'plan.lock.remove', contenu, resultat)
    return resultat
  })
}

export interface CommandePreviewRestauration {
  sectionId: string
  versionId: string
  acteurId: string
  correlationId: string
  contexte: ContextePlanification
}

/**
 * Prévisualisation de restauration (REQ-HIST-001, cas HIS-01) : lecture seule,
 * droits contrôlés, proposition soumise aux contraintes actuelles. Refusée si une
 * maintenance est apparue sur les segments cibles. Aucun effacement de l'historique.
 */
export async function previsualiserRestaurationVersion(
  pool: Pool,
  c: CommandePreviewRestauration,
): Promise<{ ok: true; segments: SegmentCommande[] } | { ok: false; violations: Violation[] }> {
  return enTransaction(pool, async client => {
    await controlerDroit(client, c.acteurId, 'planning.restore', c.sectionId)
    const v = await client.query<{ id: string; section_id: string }>(
      'SELECT id, section_id FROM plan_version WHERE id = $1',
      [c.versionId],
    )
    const version = v.rows[0]
    if (!version || version.section_id !== c.sectionId) {
      throw new ErreurCommandePlanning('NOT_FOUND', 'version introuvable sur cette section')
    }
    const origine = c.contexte.origineUtcMs
    const cibles = await lireSegmentsVersion(client, c.versionId, origine)
    const actifs = await lireSegmentsActifs(client, c.sectionId, origine)
    const verrous = await lireVerrousActifs(client, c.sectionId, origine)
    const slotIds = [...new Set([...cibles, ...actifs].map(s => s.slotId))]
    const exceptions = await lireExceptionsChevauchantes(client, slotIds, origine, origine + c.contexte.horizonSeconds * 1000)
    const contexte = preparerContexte(c.contexte, exceptions, verrous)
    const resultat = verifierRestauration(contexte, actifs, cibles)
    if (resultat.ok) {
      return { ok: true, segments: resultat.segments.map(s => versDto(origine, s)) }
    }
    return { ok: false, violations: resultat.violations }
  })
}

// ---------------------------------------------------------------------------
// Lectures : historique, verrous et outbox.
// ---------------------------------------------------------------------------

export interface VersionPlan {
  id: string
  version: number
  parentVersionId: string | null
  parentVersion: number | null
  source: 'manual' | 'aps'
  actorId: string | null
  actorName: string | null
  motive: string
  createdAt: Date
  segments: SegmentCommande[]
  changes: { operationId: string; before: SegmentCommande[]; after: SegmentCommande[] }[]
  simulationId: string | null
  profileId: string | null
  profileVersion: number | null
  parameters: Record<string, unknown> | null
}

function segmentHistoriqueDto(segment: SegmentCommande): SegmentCommande {
  return {
    ...segment,
    startAt: new Date(segment.startAt).toISOString(),
    endAt: new Date(segment.endAt).toISOString(),
    phases: segment.phases ?? undefined,
  }
}

/** Historique d'une section (REQ-HIST-001) : chaque version conserve parent, source, acteur, heure, motif et modifications. */
export async function lireVersions(pool: Pool, sectionId: string): Promise<VersionPlan[]> {
  const r = await pool.query<{
    id: string
    version: number
    parent_version_id: string | null
    parent_version: number | null
    source: string
    actor_id: string | null
    actor_name: string | null
    motive: string
    created_at: Date
    segments: SegmentCommande[] | null
    changes: { operationId: string; before: SegmentCommande[]; after: SegmentCommande[] }[] | null
    simulation_id: string | null
    profile_id: string | null
    profile_version: number | null
    parameters: unknown
  }>(
    `SELECT v.id, v.version, v.parent_version_id, parent.version AS parent_version,
            v.source, v.actor_id, u.display_name AS actor_name, v.motive, v.created_at,
            scenario.simulation_id, scenario.profile_id, scenario.profile_version, scenario.parameters,
            (SELECT json_agg(json_build_object('operationId', s.operation_id, 'slotId', s.slot_id,
                       'startAt', s.start_at, 'endAt', s.end_at, 'phases', s.phases) ORDER BY s.start_at)
               FROM plan_segment s WHERE s.version_id = v.id) AS segments,
            (SELECT json_agg(json_build_object('operationId', c.operation_id,
                       'before', c.before_segments, 'after', c.after_segments))
               FROM plan_change c WHERE c.version_id = v.id) AS changes
     FROM plan_version v
     LEFT JOIN plan_version parent ON parent.id = v.parent_version_id
     LEFT JOIN mespa_user u ON u.id = v.actor_id
     LEFT JOIN LATERAL (
       SELECT s.id AS simulation_id, si.payload->'parameters' AS parameters,
              NULLIF(si.payload->'sections'->0->>'profileId', '')::uuid AS profile_id,
              NULLIF(si.payload->'sections'->0->>'profileVersion', '')::int AS profile_version
       FROM simulation_applied_order applied
       JOIN simulation s ON s.id = applied.simulation_id
       JOIN simulation_input si ON si.id = s.input_id
       WHERE applied.plan_version_id = v.id
       ORDER BY s.created_at DESC, s.id DESC LIMIT 1
     ) scenario ON TRUE
     WHERE v.section_id = $1
     ORDER BY v.version`,
    [sectionId],
  )
  return r.rows.map(row => ({
    id: row.id,
    version: row.version,
    parentVersionId: row.parent_version_id,
    parentVersion: row.parent_version,
    source: row.source as 'manual' | 'aps',
    actorId: row.actor_id,
    actorName: row.actor_name,
    motive: row.motive,
    createdAt: row.created_at,
    // json_build_object sérialise timestamptz au format PostgreSQL : normalisé en ISO JS.
    segments: (row.segments ?? []).map(segmentHistoriqueDto),
    changes: (row.changes ?? []).map(change => ({
      ...change,
      before: change.before.map(segmentHistoriqueDto),
      after: change.after.map(segmentHistoriqueDto),
    })),
    simulationId: row.simulation_id,
    profileId: row.profile_id,
    profileVersion: row.profile_version,
    parameters: row.parameters !== null && typeof row.parameters === 'object' && !Array.isArray(row.parameters)
      ? row.parameters as Record<string, unknown>
      : null,
  }))
}

export interface VerrouLecture {
  id: string
  operationId: string
  slotId: string | null
  startAt: string
  endAt: string
  authorId: string
  motive: string
  version: number
  createdAt: Date
  removedAt: Date | null
  removedBy: string | null
  removalMotive: string | null
}

/** Verrous d'une section, actifs et retirés, avec leur version de pose. */
export async function lireVerrous(pool: Pool, sectionId: string): Promise<VerrouLecture[]> {
  const r = await pool.query<{
    id: string
    operation_id: string
    slot_id: string | null
    start_at: Date
    end_at: Date
    author_id: string
    motive: string
    version: number
    created_at: Date
    removed_at: Date | null
    removed_by: string | null
    removal_motive: string | null
  }>(
    `SELECT l.id, l.operation_id, l.slot_id, l.start_at, l.end_at, l.author_id, l.motive,
            v.version, l.created_at, l.removed_at, l.removed_by, l.removal_motive
     FROM manual_lock l JOIN plan_version v ON v.id = l.plan_version_id
     WHERE l.section_id = $1
     ORDER BY l.created_at`,
    [sectionId],
  )
  return r.rows.map(row => ({
    id: row.id,
    operationId: row.operation_id,
    slotId: row.slot_id,
    startAt: row.start_at.toISOString(),
    endAt: row.end_at.toISOString(),
    authorId: row.author_id,
    motive: row.motive,
    version: row.version,
    createdAt: row.created_at,
    removedAt: row.removed_at,
    removedBy: row.removed_by,
    removalMotive: row.removal_motive,
  }))
}

export interface EvenementOutbox {
  id: number
  eventType: string
  schemaVersion: number
  payload: unknown
  createdAt: Date
}

/** Événements de sortie non publiés, dans l'ordre durable du flux (REQ-SSE-001). */
export async function lireEvenementsNonPublies(
  client: PoolClient,
  sectionId: string,
  limite = 100,
): Promise<EvenementOutbox[]> {
  const r = await client.query<{ id: number; event_type: string; schema_version: number; payload: unknown; created_at: Date }>(
    `SELECT id, event_type, schema_version, payload, created_at
     FROM outbox_message
     WHERE section_id = $1 AND published_at IS NULL
     ORDER BY id
     LIMIT $2`,
    [sectionId, limite],
  )
  return r.rows.map(row => ({
    id: row.id,
    eventType: row.event_type,
    schemaVersion: row.schema_version,
    payload: row.payload,
    createdAt: row.created_at,
  }))
}

export async function marquerEvenementsPublies(client: PoolClient, ids: number[]): Promise<void> {
  if (ids.length === 0) return
  await client.query('UPDATE outbox_message SET published_at = now() WHERE id = ANY($1::bigint[])', [ids])
}
