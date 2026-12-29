import {
  SimulationApply,
  SimulationPreview,
  fingerprint,
  type SimulationInput,
  type VerificationViolation,
} from '@mespa/contracts'
import {
  calculerIndicateurs,
  comparerIndicateursDetaille,
  recomposerPlanSelection,
  verifierRecompositionOriginal,
  VERSION_REGLE_CHARGE,
  type ContextePlanification,
  type IndicateursComparaison,
  type PhaseSeconds,
  type PlanSegment,
} from '@mespa/domain'
import type { Pool, PoolClient } from 'pg'

import { enTransaction } from './db.js'
import { ErreurCommandePlanning } from './erreurs.js'
import {
  assurerResultatSimulationEngageable,
  contexteDomainDepuisPhotographie,
  relirePhotographieSimulationDansTransaction,
  segmentsDeResultatIndustriel,
  validerPhotographieCommandable,
  type ContextePhotographie,
} from './photographie.js'
import {
  appendAudit,
  appendOutbox,
  controlerDroit,
  controlerOperationsEngageables,
  enregistrerRecu,
  insererSegmentActif,
  insererSegmentVersion,
  lireSegmentsActifs,
  segmentEntreeVersDomaine,
  tracerRefus,
  traduireErreurPg,
  versDto,
  verifierRecu,
  type SegmentCommande,
  type TraceRefus,
} from './planning.js'
import { annulerJob, invaliderSimulationsReference, lireEntreeSimulation, transitionSimulation, type SimulationInputRow, type SimulationRow } from './simulations.js'
import { verrouillerPerimetreSections, type VersionVerrouillee } from './verrous.js'

export interface CommandePreviewSimulation {
  simulationId: string
  acteurId: string
  correlationId: string
  workOrderIds: string[]
}

export interface DifferenceOperationPreview {
  operationId: string
  orderId: string
  before: SegmentCommande[]
  after: SegmentCommande[]
}

export interface EffetVoisinPreview {
  kind: 'CAPACITY' | 'PREDECESSOR' | 'WORKFORCE' | 'SETUP'
  operationId: string
  orderId: string
  slotId?: string
  poolId?: string
  detail: string
}

export interface IndicateursPreviewDto {
  ofIncomplets: number
  ofSansEcheance: number
  retardCumuleSeconds: number
  retardMaxSeconds: number
  ofUrgentsEnRetard: number
  operationsDeplacees: number
  decalageAbsoluSeconds: number
  operationsDeplaceesParZone: Record<string, number>
  setupCount: number
  setupSeconds: number
  chargeParSlot: Record<string, number>
  ratioChargeParSlot: Record<string, number | null>
  picEffectifParGroupe: Record<string, number>
}

export interface ResultatPreviewSimulation {
  previewToken: string
  workOrderIds: string[]
  planVersion: number
  expectedVersion: number
  expiresAt: string
  modifications: number
  differences: DifferenceOperationPreview[]
  exclusions: { workOrderId: string; reason: string }[]
  segments: SegmentCommande[]
  indicators: {
    before: IndicateursPreviewDto
    after: IndicateursPreviewDto
    delta: ReturnType<typeof comparerIndicateursDetaille>
  }
  neighborEffects: EffetVoisinPreview[]
}

export interface CommandeApplicationSimulation {
  simulationId: string
  acteurId: string
  correlationId: string
  cleIdempotence: string
  workOrderIds: string[]
  previewToken: string
  motif: string
  versionAttendue: number
}

export interface ResultatApplicationSimulation {
  version: number
  appliedWorkOrderIds: string[]
  remainingWorkOrderIds: string[]
  variantRequired: boolean
  correlationId: string
  rejoue: boolean
}

export interface CommandeAbandonSimulation {
  simulationId: string
  acteurId: string
  correlationId: string
  motif: string
}

export interface OptionsEngagement {
  now?: () => Date
  previewTtlSeconds?: number
  barriers?: {
    beforePerimeterLock?: () => Promise<void>
  }
}

interface SimulationVerrouillee {
  id: string
  section_id: string
  cycle: SimulationRow['cycle']
  input_id: string
  parent_simulation_id: string | null
  author_id: string | null
}

interface ContexteSimulation {
  simulation: SimulationVerrouillee
  entree: SimulationInputRow
  originale: SimulationInput
  sectionIds: string[]
}

interface ResultatPersiste {
  id: string
  payload: unknown
  solverStatus: string
  jobState: string
  parentSectionId: string | null
}

interface PreviewRow {
  id: string
  simulation_id: string
  token: string
  actor_id: string | null
  result_id: string | null
  work_order_ids: unknown
  plan_version_id: string
  plan_version_number: number
  input_fingerprint: string
  result_fingerprint: string | null
  business_fingerprint: string | null
  parameters_fingerprint: string | null
  profile_id: string | null
  profile_version: number | null
  summary_fingerprint: string | null
  summary: unknown
  expires_at: Date | null
  consumed_at: Date | null
  invalidated_at: Date | null
}

interface ResumePreview {
  workOrderIds: string[]
  planVersionId: string
  planVersionNumber: number
  inputFingerprint: string
  resultId: string
  resultFingerprint: string
  businessFingerprint: string
  parametersFingerprint: string
  profileId: string
  profileVersion: number
  differences: DifferenceOperationPreview[]
  exclusions: { workOrderId: string; reason: string }[]
  segmentsRecomposes: SegmentCommande[]
  indicators: ResultatPreviewSimulation['indicators']
  neighborEffects: EffetVoisinPreview[]
}

interface PreparationEngagement {
  contexte: ContexteSimulation
  resultat: ResultatPersiste
  resultFingerprint: string
  photo: ContextePhotographie
  actifsLocaux: PlanSegment[]
  actifs: PlanSegment[]
  segmentsSection: PlanSegment[]
  differences: DifferenceOperationPreview[]
  exclusions: { workOrderId: string; reason: string }[]
  violations: VerificationViolation[]
  indicators: ResultatPreviewSimulation['indicators']
  neighborEffects: EffetVoisinPreview[]
  resume: ResumePreview
  remainingWorkOrderIds: string[]
}

const TTL_PREVIEW_DEFAUT = 300

function maintenant(options: OptionsEngagement): Date {
  const value = (options.now ?? (() => new Date()))()
  if (!Number.isFinite(value.getTime())) {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'horloge de commande invalide')
  }
  return value
}

function ttl(options: OptionsEngagement): number {
  const value = options.previewTtlSeconds ?? TTL_PREVIEW_DEFAUT
  if (!Number.isSafeInteger(value) || value < 1 || value > 3600) {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'durée de validité de prévisualisation invalide')
  }
  return value
}

function selectionCanonique(workOrderIds: string[]): string[] {
  const parsed = SimulationPreview.parse({ schemaVersion: 1, workOrderIds })
  return [...parsed.workOrderIds].sort()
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

function dansHorizon(segment: PlanSegment, horizonSeconds: number): boolean {
  return segment.end > 0 && segment.start < horizonSeconds
}

function erreurRevision(erreur: unknown): never {
  if (erreur instanceof ErreurCommandePlanning && erreur.code === 'VERSION_STALE') {
    throw new ErreurCommandePlanning('REVISION_STALE', erreur.message, erreur.violations, {
      details: erreur.details,
      recoveryAction: 'recalculate',
    })
  }
  throw erreur
}

async function lireSimulationVerrouillee(client: PoolClient, simulationId: string, forUpdate: boolean): Promise<SimulationVerrouillee> {
  const result = await client.query<SimulationVerrouillee>(
    `SELECT id, section_id, cycle, input_id, parent_simulation_id, author_id
     FROM simulation WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [simulationId],
  )
  const simulation = result.rows[0]
  if (!simulation) throw new ErreurCommandePlanning('NOT_FOUND', 'simulation introuvable')
  return simulation
}

async function chargerContexteSimulation(
  client: PoolClient,
  simulation: SimulationVerrouillee,
): Promise<ContexteSimulation> {
  const entree = await lireEntreeSimulation(client, simulation.input_id)
  if (!entree) throw new ErreurCommandePlanning('NOT_FOUND', 'photographie de simulation introuvable')
  let originale: SimulationInput
  try {
    originale = validerPhotographieCommandable(entree.payload)
  } catch (erreur) {
    erreurRevision(erreur)
  }
  const sectionIds = new Set<string>([simulation.section_id])
  for (const commitment of originale.externalCommitments ?? []) sectionIds.add(commitment.sectionId)
  for (const pool of originale.workforcePools) sectionIds.add(pool.sectionId)
  const poolIds = new Set<string>(originairePoolIds(originale))
  if (poolIds.size > 0) {
    const pools = await client.query<{ section_id: string }>(
      `SELECT section_id FROM workforce_pool WHERE id = ANY($1::uuid[])
       UNION
       SELECT section_id FROM workforce_pool_section WHERE pool_id = ANY($1::uuid[])`,
      [[...poolIds]],
    )
    for (const row of pools.rows) sectionIds.add(row.section_id)
  }
  return { simulation, entree, originale, sectionIds: [...sectionIds].sort() }
}

function originairePoolIds(input: SimulationInput): string[] {
  return [
    ...input.workforcePools.map(pool => pool.id),
    ...input.operations.flatMap(operation => operation.workforceNeeds.map(besoin => besoin.poolId)),
    ...(input.externalCommitments ?? []).flatMap(commitment => commitment.poolIds),
  ]
}

async function lireResultatPersiste(client: PoolClient, simulationId: string): Promise<ResultatPersiste | undefined> {
  const result = await client.query<{
    id: string
    payload: unknown
    solver_status: string
    job_state: string
    parent_section_id: string | null
  }>(
    `SELECT sr.id, sr.payload, sr.solver_status, j.state AS job_state, parent.section_id AS parent_section_id
     FROM simulation s
     JOIN job j ON j.simulation_id = s.id
     JOIN simulation_result sr ON sr.job_id = j.id AND sr.simulation_id = s.id
     LEFT JOIN simulation parent ON parent.id = s.parent_simulation_id
     WHERE s.id = $1
     ORDER BY sr.created_at DESC, sr.id DESC
     LIMIT 1`,
    [simulationId],
  )
  const row = result.rows[0]
  if (!row) return undefined
  return {
    id: row.id,
    payload: row.payload,
    solverStatus: row.solver_status,
    jobState: row.job_state,
    parentSectionId: row.parent_section_id,
  }
}

function recordMap(values: ReadonlyMap<string, number>): Record<string, number> {
  return Object.fromEntries([...values.entries()].sort(([a], [b]) => a.localeCompare(b)))
}

function recordNullableMap(values: ReadonlyMap<string, number | null>): Record<string, number | null> {
  return Object.fromEntries([...values.entries()].sort(([a], [b]) => a.localeCompare(b)))
}

function indicateursDto(values: IndicateursComparaison): IndicateursPreviewDto {
  return {
    ofIncomplets: values.ofIncomplets,
    ofSansEcheance: values.ofSansEcheance,
    retardCumuleSeconds: values.retardCumuleSeconds,
    retardMaxSeconds: values.retardMaxSeconds,
    ofUrgentsEnRetard: values.ofUrgentsEnRetard,
    operationsDeplacees: values.operationsDeplacees,
    decalageAbsoluSeconds: values.decalageAbsoluSeconds,
    operationsDeplaceesParZone: recordMap(values.operationsDeplaceesParZone),
    setupCount: values.setupCount,
    setupSeconds: values.setupSeconds,
    chargeParSlot: recordMap(values.chargeParSlot),
    ratioChargeParSlot: recordNullableMap(values.ratioChargeParSlot),
    picEffectifParGroupe: recordMap(values.picEffectifParGroupe),
  }
}

function calculerIndicateursPreview(
  contexte: ContextePlanification,
  externalOperationIds: Set<string>,
  actifs: PlanSegment[],
  recomposes: PlanSegment[],
): ResultatPreviewSimulation['indicators'] {
  const operations = contexte.operations.filter(operation => !externalOperationIds.has(operation.id))
  const avant = triSegments(actifs.filter(segment => !externalOperationIds.has(segment.operationId) && dansHorizon(segment, contexte.horizonSeconds)))
  const apres = triSegments(recomposes.filter(segment => !externalOperationIds.has(segment.operationId) && dansHorizon(segment, contexte.horizonSeconds)))
  const commun = {
    operations,
    fenetre: { debut: 0, fin: contexte.horizonSeconds },
    maintenantSeconds: contexte.nowSeconds,
    zones: contexte.zones,
    secondesOuvertesParSlot: new Map(contexte.slots.map(slot => [
      slot.id,
      slot.windows.reduce((total, window) => total + Math.max(0, window.end - window.start), 0),
    ])),
  }
  const before = calculerIndicateurs({ ...commun, segments: avant })
  const after = calculerIndicateurs({ ...commun, segments: apres, segmentsReference: avant })
  return { before: indicateursDto(before), after: indicateursDto(after), delta: comparerIndicateursDetaille(before, after) }
}

function effetsVoisins(
  contexte: ContextePlanification,
  externalOperationIds: Set<string>,
  selection: Set<string>,
  recomposes: PlanSegment[],
): EffetVoisinPreview[] {
  const operations = new Map(contexte.operations.map(operation => [operation.id, operation]))
  const selectedIds = new Set(contexte.operations.filter(operation => selection.has(operation.orderId)).map(operation => operation.id))
  const proposed = recomposes.filter(segment => selectedIds.has(segment.operationId) && dansHorizon(segment, contexte.horizonSeconds))
  const conserved = recomposes.filter(segment =>
    !selectedIds.has(segment.operationId) && !externalOperationIds.has(segment.operationId) && dansHorizon(segment, contexte.horizonSeconds),
  )
  const effects = new Map<string, EffetVoisinPreview>()
  const add = (effect: EffetVoisinPreview) => {
    const key = [effect.kind, effect.operationId, effect.slotId ?? '', effect.poolId ?? '', effect.detail].join('|')
    effects.set(key, effect)
  }
  for (const segment of conserved) {
    const operation = operations.get(segment.operationId)
    if (!operation) continue
    for (const autre of proposed) {
      const autreOperation = operations.get(autre.operationId)
      if (!autreOperation) continue
      if (segment.slotId === autre.slotId && segment.start <= autre.end && autre.start <= segment.end) {
        const kind = operation.setupKey !== autreOperation.setupKey ? 'SETUP' : 'CAPACITY'
        add({
          kind,
          operationId: operation.id,
          orderId: operation.orderId,
          slotId: segment.slotId,
          detail: `voisinage de slot avec ${autre.operationId} sur [${Math.max(segment.start, autre.start)}, ${Math.min(segment.end, autre.end)}[`,
        })
      }
      const pools = new Set((operation.workforcePhases ?? []).map(besoin => besoin.poolId))
      const shared = (autreOperation.workforcePhases ?? []).find(besoin => pools.has(besoin.poolId))
      if (shared && segment.start < autre.end && autre.start < segment.end) {
        add({
          kind: 'WORKFORCE',
          operationId: operation.id,
          orderId: operation.orderId,
          poolId: shared.poolId,
          detail: `capacité partagée avec ${autre.operationId} sur le groupe ${shared.poolId}`,
        })
      }
    }
    const linked = (operation.predecessors ?? []).some(predecessor => selectedIds.has(predecessor.id)) ||
      contexte.operations.some(candidate => selectedIds.has(candidate.id) && (candidate.predecessors ?? []).some(predecessor => predecessor.id === operation.id))
    if (linked) {
      add({
        kind: 'PREDECESSOR',
        operationId: operation.id,
        orderId: operation.orderId,
        detail: 'précédence ou successeur conservé à revalider avec la sélection',
      })
    }
  }
  return [...effects.values()].sort((a, b) =>
    a.operationId.localeCompare(b.operationId) || a.kind.localeCompare(b.kind) || a.detail.localeCompare(b.detail),
  )
}

function ajouterOperationsRealisees(photo: ContextePhotographie, input: SimulationInput): ContextePhotographie {
  const referenceMs = Date.parse(input.referenceDate)
  const relative = (value: string) => (Date.parse(value) - referenceMs) / 1000
  const existing = new Set(photo.contexte.operations.map(operation => operation.id))
  const groups = new Map<string, NonNullable<SimulationInput['activeSegments']>>()
  for (const segment of input.activeSegments ?? []) {
    if (existing.has(segment.operationId) || photo.externalOperationIds.has(segment.operationId)) continue
    const group = groups.get(segment.operationId) ?? []
    group.push(segment)
    groups.set(segment.operationId, group)
  }
  const operations = [...photo.contexte.operations]
  for (const [operationId, active] of groups) {
    const source = input.operations.find(operation => operation.id === operationId)
    const order = input.workOrders.find(candidate => candidate.id === source?.orderId)
    if (!source || !order || active.some(segment => !segment.phases)) continue
    const segments: PlanSegment[] = active.map(segment => ({
      operationId,
      slotId: segment.slotId,
      start: relative(segment.startAt),
      end: relative(segment.endAt),
      phases: segment.phases,
    }))
    const phases = segments.reduce<PhaseSeconds>((total, segment) => ({
      setup: total.setup + segment.phases!.setup,
      startup: total.startup + segment.phases!.startup,
      run: total.run + segment.phases!.run,
      unallocated: total.unallocated + segment.phases!.unallocated,
    }), { setup: 0, startup: 0, run: 0, unallocated: 0 })
    operations.push({
      id: operationId,
      orderId: order.id,
      durationSeconds: segments.reduce((total, segment) => total + segment.end - segment.start, 0),
      interruptible: source.interruptible,
      predecessors: [],
      earliestStartSeconds: undefined,
      minDelaySeconds: 0,
      slotIds: source.eligibleSlotIds,
      setupKey: source.setupKey,
      setupSeconds: phases.setup,
      phaseDurations: phases,
      workforce: source.workforceNeeds.map(besoin => ({ poolId: besoin.poolId, count: besoin.run })),
      workforcePhases: source.workforceNeeds,
      pauseRule: source.pauseRule,
      started: true,
      referenceSegments: segments,
      dueSeconds: order.dueDate ? relative(order.dueDate) : undefined,
      urgent: false,
      createdSeconds: relative(order.createdAt),
    })
  }
  return { ...photo, contexte: { ...photo.contexte, operations } }
}

async function preparerEngagement(
  client: PoolClient,
  contexteSimulation: ContexteSimulation,
  acteurId: string,
  workOrderIds: string[],
  planVersion: VersionVerrouillee,
  now: Date,
): Promise<PreparationEngagement> {
  const { simulation, entree, originale } = contexteSimulation
  const selection = selectionCanonique(workOrderIds)
  const selectionSet = new Set(selection)
  const resultat = await lireResultatPersiste(client, simulation.id)
  if (!resultat) {
    throw new ErreurCommandePlanning('CONFLICT', 'aucun résultat persisté ne peut être prévisualisé', [], { recoveryAction: 'recalculate' })
  }
  if (resultat.jobState !== 'SUCCEEDED' || !['OPTIMAL', 'FEASIBLE'].includes(resultat.solverStatus)) {
    throw new ErreurCommandePlanning('CONFLICT', 'le résultat persisté n’est pas dans un état engageable', [], { recoveryAction: 'recalculate' })
  }
  const payloadStatus = (resultat.payload as { status?: unknown } | null)?.status
  if (payloadStatus !== resultat.solverStatus) {
    throw new ErreurCommandePlanning('CONFLICT', 'le statut du résultat ne correspond pas à son enregistrement')
  }
  if (simulation.cycle !== 'DRAFT') {
    throw new ErreurCommandePlanning('CONFLICT', 'la simulation n’est plus un brouillon')
  }
  const parentAttendu = simulation.parent_simulation_id ?? undefined
  if (originale.parameters.parentSimulationId !== parentAttendu ||
    (simulation.parent_simulation_id && resultat.parentSectionId !== simulation.section_id)) {
    throw new ErreurCommandePlanning('CONFLICT', 'le parent de la simulation ne correspond pas à sa photographie')
  }
  const sectionOriginale = originale.sections.find(section => section.id === simulation.section_id)
  if (!sectionOriginale) {
    throw new ErreurCommandePlanning('FORBIDDEN', 'la photographie est hors de la portée de la simulation')
  }
  try {
    controlerRegleChargeSimulation(originale)
    assurerResultatSimulationEngageable(resultat.payload, originale, now)
  } catch (erreur) {
    erreurRevision(erreur)
  }
  let proposesDto: ReturnType<typeof segmentsDeResultatIndustriel>
  try {
    proposesDto = segmentsDeResultatIndustriel(originale, resultat.payload, now)
  } catch (erreur) {
    erreurRevision(erreur)
  }
  const latestProfile = await client.query<{ id: string; version: number }>(
    `SELECT id, version FROM scheduling_profile
     WHERE section_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
    [simulation.section_id],
  )
  const profile = latestProfile.rows[0]
  if (!profile || profile.id !== sectionOriginale.profileId || profile.version !== sectionOriginale.profileVersion) {
    throw new ErreurCommandePlanning('REVISION_STALE', 'le profil de la simulation n’est plus la version courante : recalcul requis', [], { recoveryAction: 'recalculate' })
  }
  let relecture: Awaited<ReturnType<typeof relirePhotographieSimulationDansTransaction>>
  try {
    relecture = await relirePhotographieSimulationDansTransaction(client, simulation.id, acteurId)
  } catch (erreur) {
    erreurRevision(erreur)
  }
  const photo = ajouterOperationsRealisees(
    contexteDomainDepuisPhotographie(relecture.courante.input, now),
    relecture.courante.input,
  )
  const referenceMs = Date.parse(originale.referenceDate)
  const actifsLocaux = triSegments(await lireSegmentsActifs(client, simulation.section_id, referenceMs))
  const actifsExternes = photo.segmentsActifs.filter(segment => photo.externalOperationIds.has(segment.operationId))
  const actifs = triSegments([...actifsLocaux, ...actifsExternes])
  const proposes = triSegments(proposesDto.map(segment => segmentEntreeVersDomaine(referenceMs, segment)))
  const exclusions = new Map<string, { workOrderId: string; reason: string }>()
  const exclude = (workOrderId: string, reason: string) => exclusions.set(workOrderId, { workOrderId, reason })
  for (const orderId of selection) {
    const order = originale.workOrders.find(candidate => candidate.id === orderId)
    if (!order || order.selected === false || order.sectionId !== simulation.section_id) {
      exclude(orderId, 'OF hors de la sélection ou de la section de la photographie')
      continue
    }
    if (!['RELEASED', 'IN_PROGRESS'].includes(order.state)) exclude(orderId, 'OF non libéré ou déjà clôturé')
    const operations = originale.operations.filter(operation => operation.orderId === orderId)
    if (operations.length === 0) exclude(orderId, 'OF sans opération dans la photographie')
    if (operations.some(operation => operation.completedAt)) exclude(orderId, 'OF contenant une opération réalisée : sélection entière refusée')
    if (actifsLocaux.some(segment => operations.some(operation => operation.id === segment.operationId) && !dansHorizon(segment, originale.horizonSeconds))) {
      exclude(orderId, 'OF avec des segments hors horizon : recalcul avec un horizon complet requis')
    }
  }
  const selectedOperationIds = originale.operations.filter(operation => selectionSet.has(operation.orderId)).map(operation => operation.id)
  await controlerOperationsEngageables(client, proposes.filter(segment => selectedOperationIds.includes(segment.operationId)).map(segment => segment.operationId), selection)
  const recomposition = recomposerPlanSelection(photo.contexte, actifs, proposes, selection)
  for (const exclusion of recomposition.exclusions) exclude(exclusion.workOrderId, exclusion.reason)
  const segmentsVerification = recomposition.segments.filter(segment => dansHorizon(segment, originale.horizonSeconds))
  const violations = verifierRecompositionOriginal(relecture.courante.input, selection, segmentsVerification)
  const segmentsSection = triSegments(recomposition.segments.filter(segment => !photo.externalOperationIds.has(segment.operationId)))
  const differences = recomposition.modifications.map(modification => ({
    operationId: modification.operationId,
    orderId: modification.orderId,
    before: triDto(modification.before.map(segment => versDto(referenceMs, segment))),
    after: triDto(modification.after.map(segment => versDto(referenceMs, segment))),
  })).sort((a, b) => a.operationId.localeCompare(b.operationId))
  const indicators = calculerIndicateursPreview(photo.contexte, photo.externalOperationIds, actifs, recomposition.segments)
  const neighborEffects = effetsVoisins(photo.contexte, photo.externalOperationIds, selectionSet, recomposition.segments)
  const resultFingerprint = fingerprint(resultat.payload)
  if (!entree.businessFingerprint || !entree.parametersFingerprint) {
    throw new ErreurCommandePlanning('REVISION_STALE', 'les empreintes métier et paramètres sont requises : recalcul requis', [], { recoveryAction: 'recalculate' })
  }
  const orderedExclusions = [...exclusions.values()].sort((a, b) => a.workOrderId.localeCompare(b.workOrderId) || a.reason.localeCompare(b.reason))
  const resume: ResumePreview = {
    workOrderIds: selection,
    planVersionId: planVersion.id,
    planVersionNumber: planVersion.version,
    inputFingerprint: entree.fingerprint,
    resultId: resultat.id,
    resultFingerprint,
    businessFingerprint: entree.businessFingerprint,
    parametersFingerprint: entree.parametersFingerprint,
    profileId: sectionOriginale.profileId,
    profileVersion: sectionOriginale.profileVersion,
    differences,
    exclusions: orderedExclusions,
    segmentsRecomposes: triDto(segmentsSection.map(segment => versDto(referenceMs, segment))),
    indicators,
    neighborEffects,
  }
  return {
    contexte: contexteSimulation,
    resultat,
    resultFingerprint,
    photo,
    actifsLocaux,
    actifs,
    segmentsSection,
    differences,
    exclusions: orderedExclusions,
    violations,
    indicators,
    neighborEffects,
    resume,
    remainingWorkOrderIds: (originale.selection ?? originale.workOrders.filter(order => order.selected !== false).map(order => order.id))
      .filter(orderId => !selectionSet.has(orderId)).sort(),
  }
}

function assurerRecompositionAcceptee(preparation: PreparationEngagement): void {
  if (preparation.exclusions.length > 0 || preparation.violations.length > 0) {
    throw new ErreurCommandePlanning('CONFLICT', 'la sélection recomposée est refusée : nouvelle sélection ou recalcul requis', preparation.violations, {
      details: { exclusions: preparation.exclusions },
      recoveryAction: 'preview',
    })
  }
}

export function controlerRegleChargeSimulation(payload: unknown): void {
  const value = payload as { engine?: { chargeRule?: unknown }; snapshotVersion?: unknown } | null
  if (value?.engine?.chargeRule !== VERSION_REGLE_CHARGE || value.snapshotVersion !== 2) {
    throw new ErreurCommandePlanning('VERSION_STALE', `une photographie v2 avec la règle ${VERSION_REGLE_CHARGE} et un recalcul explicite sont requis`)
  }
}

export async function previsualiserApplicationSimulation(
  pool: Pool,
  c: CommandePreviewSimulation,
  options: OptionsEngagement = {},
): Promise<ResultatPreviewSimulation> {
  const now = maintenant(options)
  const selection = selectionCanonique(c.workOrderIds)
  return enTransaction(pool, async client => {
    const simulation = await lireSimulationVerrouillee(client, c.simulationId, true)
    if (simulation.cycle !== 'DRAFT') throw new ErreurCommandePlanning('CONFLICT', 'la simulation n’est plus un brouillon')
    await controlerDroit(client, c.acteurId, 'aps.read', simulation.section_id)
    const contexteSimulation = await chargerContexteSimulation(client, simulation)
    const versions = await verrouillerPerimetreSections(client, contexteSimulation.sectionIds)
    const planVersion = versions.get(simulation.section_id)
    if (!planVersion) throw new ErreurCommandePlanning('NOT_FOUND', 'aucun plan engagé sur cette section')
    const preparation = await preparerEngagement(client, contexteSimulation, c.acteurId, selection, planVersion, now)
    assurerRecompositionAcceptee(preparation)
    const expiresAt = new Date(now.getTime() + ttl(options) * 1000)
    const token = crypto.randomUUID()
    const summaryFingerprint = fingerprint(preparation.resume)
    await client.query(
      `INSERT INTO simulation_preview (
         simulation_id, token, work_order_ids, plan_version_id, plan_version_number, input_fingerprint, summary,
         actor_id, result_id, result_fingerprint, business_fingerprint, parameters_fingerprint,
         profile_id, profile_version, summary_fingerprint, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        c.simulationId,
        token,
        JSON.stringify(selection),
        planVersion.id,
        planVersion.version,
        preparation.resume.inputFingerprint,
        JSON.stringify(preparation.resume),
        c.acteurId,
        preparation.resultat.id,
        preparation.resultFingerprint,
        preparation.resume.businessFingerprint,
        preparation.resume.parametersFingerprint,
        preparation.resume.profileId,
        preparation.resume.profileVersion,
        summaryFingerprint,
        expiresAt,
      ],
    )
    return {
      previewToken: token,
      workOrderIds: selection,
      planVersion: planVersion.version,
      expectedVersion: planVersion.version,
      expiresAt: expiresAt.toISOString(),
      modifications: preparation.differences.length,
      differences: preparation.differences,
      exclusions: preparation.exclusions,
      segments: preparation.resume.segmentsRecomposes,
      indicators: preparation.indicators,
      neighborEffects: preparation.neighborEffects,
    }
  })
}

export async function appliquerSimulation(
  pool: Pool,
  c: CommandeApplicationSimulation,
  options: OptionsEngagement = {},
): Promise<ResultatApplicationSimulation> {
  const now = maintenant(options)
  const selection = selectionCanonique(c.workOrderIds)
  SimulationApply.parse({ schemaVersion: 1, workOrderIds: selection, previewToken: c.previewToken, reason: c.motif })
  if (!Number.isSafeInteger(c.versionAttendue) || c.versionAttendue < 0) {
    throw new ErreurCommandePlanning('INVALID_CONTENT', 'version If-Match invalide')
  }
  const trace: TraceRefus = {
    acteurId: c.acteurId,
    action: 'simulation.applied',
    entity: 'simulation',
    entityId: c.simulationId,
    scope: `simulation:${c.simulationId}`,
    correlationId: c.correlationId,
  }
  try {
    return await enTransaction(pool, async client => {
      const initiale = await lireSimulationVerrouillee(client, c.simulationId, false)
      await controlerDroit(client, c.acteurId, 'aps.apply', initiale.section_id)
      const contenu = {
        simulationId: c.simulationId,
        workOrderIds: selection,
        previewToken: c.previewToken,
        motif: c.motif,
        versionAttendue: c.versionAttendue,
      }
      const rejeu = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'simulation.apply', contenu)
      if (rejeu) return { ...(rejeu as Omit<ResultatApplicationSimulation, 'rejoue'>), rejoue: true }

      const simulation = await lireSimulationVerrouillee(client, c.simulationId, true)
      await controlerDroit(client, c.acteurId, 'aps.apply', simulation.section_id)
      const rejeuApresVerrou = await verifierRecu(client, c.acteurId, c.cleIdempotence, 'simulation.apply', contenu)
      if (rejeuApresVerrou) return { ...(rejeuApresVerrou as Omit<ResultatApplicationSimulation, 'rejoue'>), rejoue: true }
      if (simulation.cycle !== 'DRAFT') throw new ErreurCommandePlanning('CONFLICT', 'la simulation a déjà été consommée')
      const contexteSimulation = await chargerContexteSimulation(client, simulation)
      await options.barriers?.beforePerimeterLock?.()
      const versions = await verrouillerPerimetreSections(client, contexteSimulation.sectionIds)
      const planVersion = versions.get(simulation.section_id)
      if (!planVersion) throw new ErreurCommandePlanning('NOT_FOUND', 'aucun plan engagé sur cette section')
      if (planVersion.version !== c.versionAttendue) {
        throw new ErreurCommandePlanning('VERSION_STALE', `version HTTP attendue ${c.versionAttendue}, version courante ${planVersion.version}`, [], { recoveryAction: 'preview' })
      }
      const preview = await client.query<PreviewRow>(
        'SELECT * FROM simulation_preview WHERE token = $1 AND simulation_id = $2 FOR UPDATE',
        [c.previewToken, c.simulationId],
      )
      const jeton = preview.rows[0]
      if (!jeton) throw new ErreurCommandePlanning('NOT_FOUND', 'jeton de prévisualisation introuvable')
      if (!jeton.actor_id || !jeton.result_id || !jeton.expires_at || !jeton.summary_fingerprint) {
        throw new ErreurCommandePlanning('REVISION_STALE', 'ce jeton antérieur à MES-025 n’est pas engageable : nouvelle prévisualisation requise', [], { recoveryAction: 'preview' })
      }
      if (jeton.actor_id !== c.acteurId) throw new ErreurCommandePlanning('FORBIDDEN', 'ce jeton appartient à un autre acteur')
      if (jeton.invalidated_at) throw new ErreurCommandePlanning('CONFLICT', 'le jeton a été invalidé par un abandon', [], { recoveryAction: 'preview' })
      if (jeton.consumed_at) throw new ErreurCommandePlanning('CONFLICT', 'le jeton a déjà été consommé', [], { recoveryAction: 'create-variant' })
      if (!jeton.expires_at || jeton.expires_at.getTime() <= now.getTime()) {
        throw new ErreurCommandePlanning('PREVIEW_EXPIRED', 'la prévisualisation a expiré : une nouvelle prévisualisation est requise', [], { recoveryAction: 'preview' })
      }
      const selectionJeton = Array.isArray(jeton.work_order_ids) ? [...jeton.work_order_ids as string[]].sort() : []
      if (JSON.stringify(selectionJeton) !== JSON.stringify(selection)) {
        throw new ErreurCommandePlanning('CONFLICT', 'la sélection diffère de celle prévisualisée', [], { recoveryAction: 'preview' })
      }
      if (jeton.plan_version_id !== planVersion.id || jeton.plan_version_number !== planVersion.version) {
        throw new ErreurCommandePlanning('REVISION_STALE', 'la version du plan a changé : nouvelle prévisualisation requise', [], { recoveryAction: 'preview' })
      }
      const preparation = await preparerEngagement(client, contexteSimulation, c.acteurId, selection, planVersion, now)
      assurerRecompositionAcceptee(preparation)
      if (
        jeton.result_id !== preparation.resultat.id ||
        jeton.result_fingerprint !== preparation.resultFingerprint ||
        jeton.input_fingerprint !== preparation.resume.inputFingerprint ||
        jeton.business_fingerprint !== preparation.resume.businessFingerprint ||
        jeton.parameters_fingerprint !== preparation.resume.parametersFingerprint ||
        jeton.profile_id !== preparation.resume.profileId ||
        jeton.profile_version !== preparation.resume.profileVersion ||
        !jeton.summary_fingerprint ||
        jeton.summary_fingerprint !== fingerprint(preparation.resume)
      ) {
        throw new ErreurCommandePlanning('REVISION_STALE', 'le résultat ou la prévisualisation ne correspond plus aux données vivantes', [], { recoveryAction: 'preview' })
      }

      const referenceMs = Date.parse(preparation.contexte.originale.referenceDate)
      const nouvelleVersion = planVersion.version + 1
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO plan_version (section_id, version, parent_version_id, source, actor_id, motive)
         VALUES ($1, $2, $3, 'aps', $4, $5) RETURNING id`,
        [simulation.section_id, nouvelleVersion, planVersion.id, c.acteurId, c.motif],
      )
      const versionId = inserted.rows[0]!.id
      for (const segment of preparation.segmentsSection) await insererSegmentVersion(client, versionId, referenceMs, segment)
      const selectedOperationIds = new Set(
        preparation.contexte.originale.operations.filter(operation => selection.includes(operation.orderId)).map(operation => operation.id),
      )
      for (const operationId of selectedOperationIds) {
        const before = triDto(preparation.actifsLocaux.filter(segment => segment.operationId === operationId).map(segment => versDto(referenceMs, segment)))
        const after = triDto(preparation.segmentsSection.filter(segment => segment.operationId === operationId).map(segment => versDto(referenceMs, segment)))
        if (fingerprint(before) !== fingerprint(after)) {
          await client.query(
            'INSERT INTO plan_change (version_id, operation_id, before_segments, after_segments) VALUES ($1, $2, $3, $4)',
            [versionId, operationId, JSON.stringify(before), JSON.stringify(after)],
          )
        }
      }
      await client.query('DELETE FROM plan_segment_active WHERE section_id = $1', [simulation.section_id])
      for (const segment of preparation.segmentsSection) {
        await insererSegmentActif(client, simulation.section_id, versionId, referenceMs, segment)
      }
      const consumed = await client.query(
        `UPDATE simulation_preview SET consumed_at = $2
         WHERE id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`,
        [jeton.id, now],
      )
      if (consumed.rowCount !== 1) throw new ErreurCommandePlanning('CONFLICT', 'le jeton a été consommé concurremment')
      for (const orderId of selection) {
        await client.query(
          `INSERT INTO simulation_applied_order (simulation_id, work_order_id, plan_version_id)
           VALUES ($1, $2, $3)`,
          [c.simulationId, orderId, versionId],
        )
      }
      if (!await transitionSimulation(client, c.simulationId, 'APPLIED', ['DRAFT'])) {
        throw new ErreurCommandePlanning('CONFLICT', 'transition de cycle refusée')
      }
      await appendAudit(client, {
        actorId: c.acteurId,
        action: 'simulation.applied',
        entity: 'simulation',
        entityId: c.simulationId,
        scope: `section:${simulation.section_id}`,
        correlationId: c.correlationId,
        result: 'ok',
        motive: c.motif,
        payload: { version: nouvelleVersion, workOrderIds: selection, resultId: preparation.resultat.id },
      })
      await appendOutbox(client, simulation.section_id, 'plan.committed', {
        schemaVersion: 1,
        planVersion: nouvelleVersion,
        scope: 'section',
        sectionId: simulation.section_id,
        source: 'aps',
        simulationId: c.simulationId,
      })
      await invaliderSimulationsReference(client, {
        sectionId: simulation.section_id,
        exceptSimulationId: c.simulationId,
        planVersionId: versionId,
        acteurId: c.acteurId,
        correlationId: c.correlationId,
        now,
      })
      const resultat: ResultatApplicationSimulation = {
        version: nouvelleVersion,
        appliedWorkOrderIds: selection,
        remainingWorkOrderIds: preparation.remainingWorkOrderIds,
        variantRequired: preparation.remainingWorkOrderIds.length > 0,
        correlationId: c.correlationId,
        rejoue: false,
      }
      await enregistrerRecu(client, c.acteurId, c.cleIdempotence, 'simulation.apply', contenu, {
        version: resultat.version,
        appliedWorkOrderIds: resultat.appliedWorkOrderIds,
        remainingWorkOrderIds: resultat.remainingWorkOrderIds,
        variantRequired: resultat.variantRequired,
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

export async function abandonnerSimulationEngagement(
  pool: Pool,
  c: CommandeAbandonSimulation,
  options: OptionsEngagement = {},
): Promise<{ cycle: 'DISCARDED' }> {
  const now = maintenant(options)
  const trace: TraceRefus = {
    acteurId: c.acteurId,
    action: 'simulation.discarded',
    entity: 'simulation',
    entityId: c.simulationId,
    scope: `simulation:${c.simulationId}`,
    correlationId: c.correlationId,
  }
  try {
    return await enTransaction(pool, async client => {
      const simulation = await lireSimulationVerrouillee(client, c.simulationId, true)
      await controlerDroit(client, c.acteurId, 'aps.discard', simulation.section_id)
      if (simulation.cycle !== 'DRAFT') throw new ErreurCommandePlanning('CONFLICT', 'la simulation n’est plus un brouillon')
      const contexteSimulation = await chargerContexteSimulation(client, simulation)
      await verrouillerPerimetreSections(client, contexteSimulation.sectionIds)
      await client.query(
        `UPDATE simulation_preview SET invalidated_at = $2
         WHERE simulation_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`,
        [c.simulationId, now],
      )
      const jobs = await client.query<{ id: string }>(
        "SELECT id FROM job WHERE simulation_id = $1 AND state IN ('QUEUED', 'RUNNING') ORDER BY id FOR UPDATE",
        [c.simulationId],
      )
      for (const job of jobs.rows) await annulerJob(client, job.id)
      if (!await transitionSimulation(client, c.simulationId, 'DISCARDED', ['DRAFT'])) {
        throw new ErreurCommandePlanning('CONFLICT', 'abandon concurrent de la simulation')
      }
      await appendAudit(client, {
        actorId: c.acteurId,
        action: 'simulation.discarded',
        entity: 'simulation',
        entityId: c.simulationId,
        scope: `section:${simulation.section_id}`,
        correlationId: c.correlationId,
        result: 'ok',
        motive: c.motif,
        payload: { invalidatedPreviews: true },
      })
      return { cycle: 'DISCARDED' as const }
    })
  } catch (erreur) {
    const traduit = traduireErreurPg(erreur)
    await tracerRefus(pool, trace, traduit)
    throw traduit
  }
}
