import { randomBytes } from 'node:crypto'

import { construireReference, verifierPlan } from '../packages/domain/dist/index.js'
import {
  amorcerInstallation,
  affecterCalendrierAdmin,
  construirePhotographieDansTransaction,
  contexteDomainDepuisPhotographie,
  creerCalendrierAdmin,
  creerEffectifAdmin,
  creerGroupeAlternativesAdmin,
  creerOFAdmin,
  creerRessourceAdmin,
  creerSectionAdmin,
  creerUtilisateurAdmin,
  engagerVersionInitiale,
  enTransaction,
  enregistrerBrouillonGammeAdmin,
  libererOFAdmin,
  lireResultatSimulation,
  lireSegmentsResultatSimulationDansTransaction,
  publierGammeAdmin,
  soumettreSimulationServeur,
} from '../packages/persistence/dist/index.js'
import { generatePerformanceProfile } from './generate-v2.mjs'
import { schedulerSession } from './perf-02-auth.mjs'
import { prepareAtelierPerformanceStack } from './perf-02-atelier.mjs'

function iso(originMs, seconds) {
  return new Date(originMs + seconds * 1000).toISOString()
}

function commandBase(actorId, at, reason) {
  return {
    acteurId: actorId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    reason,
    at,
  }
}

async function waitInitialJob(pool, jobId, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const result = await pool.query('SELECT state, last_error FROM job WHERE id = $1', [jobId])
    const job = result.rows[0]
    if (!job) throw new Error('job initial introuvable')
    if (job.state === 'SUCCEEDED') return job
    if (['FAILED', 'CANCELLED'].includes(job.state)) {
      throw new Error(`calcul initial ${job.state}: ${job.last_error ?? 'sans détail'}`)
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('calcul initial non terminé dans le délai de préparation')
}

async function loadReferences(pool, data, adminId, siteId, originMs, schedulerEmail, schedulerPassword) {
  const at = new Date(originMs)
  const section = data.sections[0]
  const createdSection = await creerSectionAdmin(pool, commandBase(adminId, at, 'Section de charge fictive'), {
    schemaVersion: 1,
    kind: 'section.create',
    reason: 'Section de charge fictive',
    siteId,
    code: section.code,
    name: section.name,
  })
  const sectionId = createdSection.sectionId
  const scheduler = await creerUtilisateurAdmin(pool, commandBase(adminId, at, 'Ordonnanceur de charge fictif'), {
    schemaVersion: 1,
    kind: 'user.create',
    reason: 'Ordonnanceur de charge fictif',
    email: schedulerEmail,
    displayName: 'Ordonnanceur PERF fictif',
    password: schedulerPassword,
    roleCode: 'ordonnanceur',
    scope: { kind: 'section', refId: sectionId },
  })
  const resourceByCode = new Map()
  const calendar = data.calendars[0]
  for (const resource of data.resources) {
    const created = await creerRessourceAdmin(pool, commandBase(adminId, at, `Ressource fictive ${resource.code}`), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: `Ressource fictive ${resource.code}`,
      sectionId,
      code: resource.code,
      resourceKind: 'machine',
      slots: [{ label: `Slot ${resource.code}`, initialSetupKey: 'famille-0' }],
    })
    const exceptions = [
      ...calendar.exceptions.map(exception => ({
        kind: exception.kind,
        startAt: iso(originMs, exception.start),
        endAt: iso(originMs, exception.end),
        label: exception.label,
      })),
      ...resource.maintenance.map((exception, index) => ({
        kind: 'maintenance',
        startAt: iso(originMs, exception.start),
        endAt: iso(originMs, exception.end),
        label: `Maintenance fictive ${resource.code} ${index + 1}`,
      })),
    ]
    const createdCalendar = await creerCalendrierAdmin(pool, commandBase(adminId, at, `Calendrier fictif ${resource.code}`), {
      schemaVersion: 1,
      kind: 'calendar.create',
      reason: `Calendrier fictif ${resource.code}`,
      siteId,
      label: `Calendrier ${resource.code}`,
      cycles: calendar.cycles,
      exceptions,
    })
    await affecterCalendrierAdmin(pool, commandBase(adminId, at, `Affectation fictive ${resource.code}`), {
      schemaVersion: 1,
      kind: 'calendar.assign',
      reason: `Affectation fictive ${resource.code}`,
      calendarId: createdCalendar.calendarId,
      cycleId: createdCalendar.cycleIds[0],
      resourceId: created.resourceId,
      fromAt: iso(originMs, -3600),
      toAt: iso(originMs, data.horizonSeconds + 86400),
    })
    resourceByCode.set(resource.code, { resourceId: created.resourceId, slotId: created.slotIds[0] })
  }
  const groupById = new Map()
  for (const group of data.resourceGroups) {
    const created = await creerGroupeAlternativesAdmin(pool, commandBase(adminId, at, `Groupe fictif ${group.id}`), {
      schemaVersion: 1,
      kind: 'resource-group.create',
      reason: `Groupe fictif ${group.id}`,
      sectionId,
      code: group.id,
      slotIds: group.machineIds.map(machineId => resourceByCode.get(machineId).slotId),
    })
    groupById.set(group.id, created.groupId)
  }
  const poolById = new Map()
  for (const workforce of data.workforcePools) {
    const created = await creerEffectifAdmin(pool, commandBase(adminId, at, `Effectif fictif ${workforce.id}`), {
      schemaVersion: 1,
      kind: 'workforce.create',
      reason: `Effectif fictif ${workforce.id}`,
      sectionId,
      code: workforce.id,
      windows: workforce.windows.map(window => ({
        startAt: iso(originMs, window.start),
        endAt: iso(originMs, window.end),
        headcount: window.headcount,
      })),
    })
    poolById.set(workforce.id, created.poolId)
  }
  const routingById = new Map()
  for (const routing of data.routings) {
    const draft = await enregistrerBrouillonGammeAdmin(pool, commandBase(adminId, at, `Brouillon fictif ${routing.id}`), {
      schemaVersion: 1,
      kind: 'routing.draft',
      reason: `Brouillon fictif ${routing.id}`,
      siteId,
      articleCode: routing.articleCode,
      unit: 'piece',
      revisionCode: routing.revisionCode,
      revisionVersion: 1,
      routingCode: routing.routingCode,
      routingVersion: 1,
      steps: routing.steps.map(step => ({
        code: step.code,
        position: step.position,
        quantityReference: step.quantityReference,
        quantityUnit: step.quantityUnit,
        rawTimeSeconds: step.rawTimeSeconds,
        rawTimeUnit: step.rawTimeUnit,
        setupSeconds: step.setupSeconds,
        startupSeconds: step.startupSeconds,
        efficiencyRatio: step.efficiencyRatio,
        efficiencyUnit: step.efficiencyUnit,
        interruptible: step.interruptible,
        pauseRule: step.pauseRule,
        setupKey: step.setupKey,
        slotIds: [],
        groupIds: [groupById.get(step.resourceGroupId)],
        workforce: [{
          poolId: poolById.get(step.workforcePoolId),
          setup: step.workforce.setup,
          startup: step.workforce.startup,
          run: step.workforce.run,
        }],
        predecessors: step.predecessors,
      })),
    })
    const published = await publierGammeAdmin(pool, commandBase(adminId, at, `Publication fictive ${routing.id}`), {
      schemaVersion: 1,
      kind: 'routing.publish',
      reason: `Publication fictive ${routing.id}`,
      routingId: draft.routingId,
      expectedVersion: draft.lockVersion,
    })
    routingById.set(routing.id, published.articleRevisionId)
  }
  let releasedOperations = 0
  for (const order of data.workOrders) {
    const created = await creerOFAdmin(pool, commandBase(adminId, at, `OF fictif ${order.id}`), {
      schemaVersion: 1,
      kind: 'work-order.create',
      reason: `OF fictif ${order.id}`,
      sectionId,
      articleRevisionId: routingById.get(order.routingId),
      quantity: order.quantity,
      unit: order.unit,
      dueAt: iso(originMs, order.dueOffsetSeconds),
      externalRef: { source: order.externalRef.source, number: order.externalRef.number },
      urgency: order.urgent ? {
        motive: order.urgentMotive,
        weight: 5,
        validUntil: iso(originMs, data.horizonSeconds),
      } : undefined,
    })
    const released = await libererOFAdmin(pool, commandBase(adminId, at, `Libération fictive ${order.id}`), {
      schemaVersion: 1,
      kind: 'work-order.release',
      reason: `Libération fictive ${order.id}`,
      workOrderId: created.workOrderId,
      expectedVersion: created.version,
      confirmation: true,
    })
    releasedOperations += released.operationIds.length
  }
  if (releasedOperations !== data.operations.length) {
    throw new Error(`opérations libérées ${releasedOperations} au lieu de ${data.operations.length}`)
  }
  return { sectionId, profileId: createdSection.profileId, schedulerId: scheduler.userId }
}

async function initialPhotograph(pool, data, references, originMs, timeBudgetSeconds) {
  return enTransaction(pool, client => construirePhotographieDansTransaction(client, {
    sectionId: references.sectionId,
    acteurId: references.schedulerId,
    correlationId: crypto.randomUUID(),
    referenceDate: new Date(originMs),
    horizonSeconds: data.horizonSeconds,
    profileId: references.profileId,
    parameters: { seed: 42, threads: 1, timeBudgetSeconds },
    hypotheses: [],
    hypothesesCanonical: [],
  }))
}

async function engageInitialPlan(pool, data, references, originMs, timeBudgetSeconds) {
  const accepted = await soumettreSimulationServeur(pool, {
    acteurId: references.schedulerId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    referenceDate: new Date(originMs),
    commande: {
      schemaVersion: 1,
      sectionId: references.sectionId,
      horizonSeconds: data.horizonSeconds,
      profileId: references.profileId,
      label: `Plan initial PERF-02 ${data.profile} ${data.profil}`,
      parameters: { seed: 42, threads: 1, timeBudgetSeconds },
      hypotheses: [],
    },
  })
  await waitInitialJob(pool, accepted.jobId, (timeBudgetSeconds + 600) * 1000)
  const stored = await enTransaction(pool, client => lireResultatSimulation(client, accepted.simulationId))
  const payload = stored?.payload
  if (!stored || !['OPTIMAL', 'FEASIBLE'].includes(stored.solverStatus) || payload?.complete !== true ||
      payload?.verification?.decision !== 'ACCEPTED' || payload?.operationStates?.length !== data.operations.length) {
    throw new Error('le plan initial ne contient pas une solution complète vérifiée sur les opérations réelles')
  }
  const segments = await enTransaction(pool, client => lireSegmentsResultatSimulationDansTransaction(client, accepted.simulationId))
  if (segments.length !== data.operations.length) {
    throw new Error(`segments initiaux ${segments.length} au lieu de ${data.operations.length}`)
  }
  const photo = await initialPhotograph(pool, data, references, originMs, timeBudgetSeconds)
  const domain = contexteDomainDepuisPhotographie(photo.input, new Date(originMs))
  await engagerVersionInitiale(pool, {
    sectionId: references.sectionId,
    acteurId: references.schedulerId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: `Plan initial vérifié PERF-02 ${data.profile} ${data.profil}`,
    segments,
    contexte: domain.contexte,
  })
  return accepted.simulationId
}

function preparationErrorDetails(reference, violations, expected) {
  const counts = {}
  for (const violation of violations) counts[violation.code] = (counts[violation.code] ?? 0) + 1
  return {
    unplacedCount: reference.unplaced.length,
    unplacedSample: reference.unplaced.slice(0, 10),
    violationCount: violations.length,
    violationCounts: counts,
    violationSample: violations.slice(0, 20),
    segments: reference.segments.length,
    expected,
  }
}

async function engageReferenceInitialPlan(pool, data, references, originMs, timeBudgetSeconds) {
  const startedAt = performance.now()
  const photo = await initialPhotograph(pool, data, references, originMs, timeBudgetSeconds)
  const { contexte } = contexteDomainDepuisPhotographie(photo.input, new Date(originMs))
  const base = {
    horizonSeconds: contexte.horizonSeconds,
    operations: contexte.operations,
    slots: contexte.slots,
    setupRules: contexte.setupRules,
    workforcePools: contexte.workforcePools,
    zones: contexte.zones,
    nowSeconds: contexte.nowSeconds,
  }
  const reference = construireReference(base, undefined, { initialAssignment: true })
  const verification = verifierPlan({ ...base, segments: reference.segments })
  const violations = verification.violations.filter(violation => violation.code !== 'FROZEN_WINDOW')
  const initialVerification = { ...verification, ok: violations.length === 0, violations }
  if (reference.unplaced.length > 0 || !initialVerification.ok || reference.segments.length !== data.operations.length) {
    throw new Error(`référence initiale incomplète ou invalide: ${JSON.stringify(preparationErrorDetails(reference, initialVerification.violations, data.operations.length))}`)
  }
  await engagerVersionInitiale(pool, {
    sectionId: references.sectionId,
    acteurId: references.schedulerId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    motif: `Plan initial de référence vérifié PERF-02 ${data.profile} ${data.profil}`,
    segments: reference.segments.map(segment => ({
      operationId: segment.operationId,
      slotId: segment.slotId,
      startAt: new Date(originMs + segment.start * 1000),
      endAt: new Date(originMs + segment.end * 1000),
      phases: segment.phases,
    })),
    contexte,
  })
  return {
    mode: 'reference-verified',
    verificationMode: 'complete-per-placement-and-final-initial-assignment',
    durationMs: performance.now() - startedAt,
    segmentCount: reference.segments.length,
    unplacedCount: reference.unplaced.length,
    verificationOk: initialVerification.ok,
    frozenWindowViolationsAccepted: verification.violations.length - violations.length,
  }
}

async function independentCounts(pool, sectionId) {
  const result = await pool.query(`SELECT
    (SELECT count(*)::int FROM resource WHERE section_id = $1) AS resources,
    (SELECT count(*)::int FROM work_order WHERE section_id = $1) AS "workOrders",
    (SELECT count(*)::int FROM work_order_operation o JOIN work_order w ON w.id = o.work_order_id WHERE w.section_id = $1) AS operations,
    (SELECT count(*)::int FROM plan_segment_active WHERE section_id = $1) AS segments`, [sectionId])
  return result.rows[0]
}

export async function preparePerformanceStack({ pool, baseURL, profile, variant, horizonDays = 30, initialBudgetSeconds = 60, sectionKey = 'A' }) {
  if (profile === 'ATELIER') {
    return prepareAtelierPerformanceStack({ pool, baseURL, variant, sectionKey, initialBudgetSeconds })
  }
  const generated = generatePerformanceProfile(profile, variant, 42, { horizonDays })
  const data = generated.data
  if (data.schema !== 'mespa-performance-load-v1') throw new Error('ce chargeur exige un profil CALCUL, VUE ou VOLUME chargeable')
  const originMs = Date.parse(data.origin)
  const adminPassword = randomBytes(24).toString('base64url')
  const schedulerPassword = randomBytes(24).toString('base64url')
  const schedulerEmail = `perf-${profile.toLowerCase()}-${variant}@example.invalid`
  const admin = await amorcerInstallation(pool, {
    email: `admin-perf-${profile.toLowerCase()}-${variant}@example.invalid`,
    displayName: 'Administrateur PERF fictif',
    password: adminPassword,
    siteCode: `PERF-${profile}-${variant}`.toUpperCase(),
    timezone: data.timeZone,
    correlationId: crypto.randomUUID(),
    at: new Date(originMs),
  })
  const references = await loadReferences(
    pool,
    data,
    admin.userId,
    admin.siteId,
    originMs,
    schedulerEmail,
    schedulerPassword,
  )
  const initialPlanMode = profile === 'CALCUL' ? 'cpsat' : 'reference-verified'
  const initialSimulationId = initialPlanMode === 'cpsat'
    ? await engageInitialPlan(pool, data, references, originMs, initialBudgetSeconds)
    : null
  const initialReference = initialPlanMode === 'reference-verified'
    ? await engageReferenceInitialPlan(pool, data, references, originMs, initialBudgetSeconds)
    : null
  const counts = await independentCounts(pool, references.sectionId)
  const expected = {
    resources: generated.cardinalities.resources,
    workOrders: generated.cardinalities.workOrders,
    operations: generated.cardinalities.operations,
    segments: generated.cardinalities.segments ?? generated.cardinalities.operations,
  }
  if (JSON.stringify(counts) !== JSON.stringify(expected)) {
    throw new Error(`cardinalités persistées ${JSON.stringify(counts)} différentes de ${JSON.stringify(expected)}`)
  }
  const sessionCookie = await schedulerSession(baseURL, schedulerEmail, schedulerPassword)
  return {
    env: {
      MESPA_URL: baseURL,
      MESPA_PERF_SECTION: references.sectionId,
      MESPA_PERF_ACTOR_ID: references.schedulerId,
      MESPA_PERF_PROFILE_ID: references.profileId,
      MESPA_PERF_HORIZON_SECONDS: String(data.horizonSeconds),
      MESPA_PERF_EXPECTED_OPERATIONS: String(generated.cardinalities.operations),
      MESPA_PERF_EXPECTED_SEGMENTS: String(expected.segments),
      MESPA_PERF_FROM: data.origin,
      MESPA_PERF_TO: iso(originMs, data.horizonSeconds),
      MESPA_SESSION_COOKIE: sessionCookie,
    },
    profile: generated.profile,
    variant: generated.variant,
    seed: generated.seed,
    generatorVersion: generated.generatorVersion,
    sha256: generated.sha256,
    cardinalities: counts,
    initialSimulationId,
    initialPlan: {
      mode: initialPlanMode,
      simulationId: initialSimulationId,
      reference: initialReference,
    },
  }
}
