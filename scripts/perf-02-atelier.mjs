import { randomBytes } from 'node:crypto'

import { localVersUtc, phaseSecondsTotal } from '../packages/domain/dist/index.js'
import {
  ajouterExceptionCalendrierAdmin,
  attribuerRoleAdmin,
  affecterCalendrierAdmin,
  amorcerInstallation,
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
  partagerEffectifAdmin,
  poserVerrou,
  publierGammeAdmin,
} from '../packages/persistence/dist/index.js'
import { generateAtelierManifest } from './atelier-manifest.mjs'
import { schedulerSession } from './perf-02-auth.mjs'

function commandBase(actorId, at, reason) {
  return {
    acteurId: actorId,
    correlationId: crypto.randomUUID(),
    cleIdempotence: crypto.randomUUID(),
    reason,
    at,
  }
}

function localToIso(manifest, local) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(local)
  if (!match) throw new Error(`horaire local ATELIER invalide: ${local}`)
  const [, year, month, day, hour, minute, second] = match
  if (Number(second) !== 0) throw new Error(`secondes non nulles non prises en charge: ${local}`)
  const result = localVersUtc(manifest.timezone, {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
  })
  if (!result.ok) throw new Error(`horaire local ATELIER ambigu ou inexistant: ${local}`)
  return new Date(result.utcMs).toISOString()
}

async function photograph(pool, world, manifest, sectionKey, timeBudgetSeconds) {
  return enTransaction(pool, client => construirePhotographieDansTransaction(client, {
    sectionId: world.sections[sectionKey].id,
    acteurId: world.schedulers[sectionKey],
    correlationId: crypto.randomUUID(),
    referenceDate: new Date(manifest.origin),
    horizonSeconds: manifest.horizonSeconds,
    profileId: world.sections[sectionKey].profileId,
    parameters: { seed: 42, threads: 1, timeBudgetSeconds },
    hypotheses: [],
    hypothesesCanonical: [],
  }))
}

async function contextFor(pool, world, manifest, sectionKey, timeBudgetSeconds) {
  const photo = await photograph(pool, world, manifest, sectionKey, timeBudgetSeconds)
  return contexteDomainDepuisPhotographie(photo.input, new Date(manifest.origin)).contexte
}

function expectedSetupSeconds(photo, sectionId, operation, previousKey) {
  const base = operation.phaseDurations.setup
  if (operation.setupKey === undefined) return base
  const rules = photo.input.setupRules ?? []
  if (previousKey !== null && previousKey !== undefined) {
    const rule = rules.find(candidate => candidate.sectionId === sectionId && candidate.fromSetupKey === previousKey && candidate.toSetupKey === operation.setupKey)
    if (rule) return rule.setupSeconds
    return previousKey === operation.setupKey ? 0 : base
  }
  const possible = new Set([
    base,
    0,
    ...rules.filter(rule => rule.sectionId === sectionId && rule.toSetupKey === operation.setupKey).map(rule => rule.setupSeconds),
  ])
  if (possible.size !== 1) throw new Error(`réglage initial ambigu pour ${operation.id}`)
  return [...possible][0]
}

async function scheduleAtelier(pool, world, manifest, timeBudgetSeconds) {
  const photos = {
    A: await photograph(pool, world, manifest, 'A', timeBudgetSeconds),
    B: await photograph(pool, world, manifest, 'B', timeBudgetSeconds),
  }
  const originMs = Date.parse(manifest.origin)
  const slotKeys = new Map()
  for (const photo of Object.values(photos)) {
    for (const resource of photo.input.resources) {
      for (const slot of resource.slots) slotKeys.set(slot.id, slot.initialSetupKey ?? null)
    }
  }
  const orderKeys = new Map(Object.entries(world.orders).map(([key, order]) => [order.orderId, key]))
  const pending = []
  for (const sectionKey of ['A', 'B']) {
    for (const operation of photos[sectionKey].input.operations) {
      pending.push({ sectionKey, operation, orderKey: orderKeys.get(operation.orderId) ?? operation.orderId })
    }
  }
  pending.sort((left, right) => {
    if (left.sectionKey !== right.sectionKey) return left.sectionKey.localeCompare(right.sectionKey)
    return left.orderKey.localeCompare(right.orderKey, 'en', { numeric: true }) ||
      left.operation.label.localeCompare(right.operation.label, 'en', { numeric: true }) ||
      left.operation.id.localeCompare(right.operation.id)
  })
  const scheduled = []
  const ends = new Map()
  let cursor = manifest.initialPlanStartSeconds
  while (pending.length > 0) {
    const index = pending.findIndex(candidate => candidate.operation.predecessors.every(predecessor => ends.has(predecessor.operationId) || predecessor.completedAt))
    if (index < 0) throw new Error('graphe ATELIER cyclique ou prédécesseur absent')
    const candidate = pending.splice(index, 1)[0]
    const operation = candidate.operation
    const predecessorEnd = Math.max(0, ...operation.predecessors.map(predecessor => {
      const end = ends.get(predecessor.operationId)
      return end === undefined ? 0 : end + predecessor.minDelaySeconds
    }))
    const start = Math.max(cursor, predecessorEnd, (Date.parse(operation.earliestStart) - originMs) / 1000)
    const slotId = [...operation.eligibleSlotIds].sort()[0]
    if (!slotId) throw new Error(`aucune ressource éligible pour ${operation.id}`)
    const setup = expectedSetupSeconds(
      photos[candidate.sectionKey],
      world.sections[candidate.sectionKey].id,
      operation,
      slotKeys.get(slotId),
    )
    const phases = {
      setup,
      startup: operation.phaseDurations.startup,
      run: operation.phaseDurations.run,
      unallocated: 0,
    }
    const end = start + setup + phases.startup + phases.run
    scheduled.push({
      sectionKey: candidate.sectionKey,
      orderKey: candidate.orderKey,
      operationId: operation.id,
      slotId,
      start,
      end,
      phases,
      baseSetupSeconds: operation.phaseDurations.setup,
      remainingSeconds: operation.calculatedRemainingSeconds ?? operation.remainingSeconds ?? phaseSecondsTotal(phases),
    })
    slotKeys.set(slotId, operation.setupKey ?? null)
    ends.set(operation.id, end)
    cursor = end
  }
  return scheduled
}

async function loadAtelierReferences(pool, world, manifest) {
  const at = new Date(manifest.origin)
  for (const section of manifest.sections) {
    const created = await creerSectionAdmin(pool, commandBase(world.adminId, at, `Section ${section.code}`), {
      schemaVersion: 1,
      kind: 'section.create',
      reason: `Section ${section.code}`,
      siteId: world.siteId,
      code: section.code,
      name: section.name,
    })
    world.sections[section.key] = { id: created.sectionId, profileId: created.profileId }
    const scheduler = await creerUtilisateurAdmin(pool, commandBase(world.adminId, at, `Ordonnanceur ${section.key}`), {
      schemaVersion: 1,
      kind: 'user.create',
      reason: `Ordonnanceur ${section.key}`,
      email: `perf-atelier-${section.key.toLowerCase()}@example.invalid`,
      displayName: `Ordonnanceur ATELIER ${section.key}`,
      password: world.schedulerPassword,
      roleCode: 'ordonnanceur',
      scope: { kind: 'section', refId: created.sectionId },
    })
    world.schedulers[section.key] = scheduler.userId
  }
  const schedulerBVersion = await pool.query('SELECT lock_version FROM mespa_user WHERE id = $1', [world.schedulers.B])
  await attribuerRoleAdmin(pool, commandBase(world.adminId, at, 'Lecture des engagements partagés A par le responsable B'), {
    schemaVersion: 1,
    kind: 'user.role.grant',
    reason: 'Lecture des engagements partagés A par le responsable B',
    userId: world.schedulers.B,
    expectedVersion: schedulerBVersion.rows[0].lock_version,
    roleCode: 'lecteur',
    scope: { kind: 'section', refId: world.sections.A.id },
  })
  for (const machine of manifest.machines) {
    const resource = await creerRessourceAdmin(pool, commandBase(world.adminId, at, `Machine ${machine.key}`), {
      schemaVersion: 1,
      kind: 'resource.create',
      reason: `Machine ${machine.key}`,
      sectionId: world.sections[machine.sectionKey].id,
      code: machine.code,
      resourceKind: 'machine',
      slots: [{ label: machine.slotLabel, initialSetupKey: machine.initialSetupKey }],
    })
    const calendar = await creerCalendrierAdmin(pool, commandBase(world.adminId, at, `Calendrier ${machine.key}`), {
      schemaVersion: 1,
      kind: 'calendar.create',
      reason: `Calendrier ${machine.key}`,
      siteId: world.siteId,
      label: `Calendrier ${machine.key}`,
      cycles: [{ label: 'Continu', shifts: [{ daysOfWeek: [1, 2, 3, 4, 5, 6, 7], startLocal: '00:00', endLocal: '00:00' }] }],
      exceptions: [],
    })
    await affecterCalendrierAdmin(pool, commandBase(world.adminId, at, `Affectation ${machine.key}`), {
      schemaVersion: 1,
      kind: 'calendar.assign',
      reason: `Affectation ${machine.key}`,
      calendarId: calendar.calendarId,
      cycleId: calendar.cycleIds[0],
      resourceId: resource.resourceId,
      fromAt: new Date(Date.parse(manifest.origin) - 3600 * 1000).toISOString(),
      toAt: new Date(Date.parse(manifest.origin) + (manifest.horizonSeconds + 86400) * 1000).toISOString(),
    })
    world.machines[machine.key] = {
      resourceId: resource.resourceId,
      slotId: resource.slotIds[0],
      calendarId: calendar.calendarId,
      cycleId: calendar.cycleIds[0],
    }
  }
  for (const group of manifest.resourceGroups) {
    const created = await creerGroupeAlternativesAdmin(pool, commandBase(world.adminId, at, `Groupe ${group.key}`), {
      schemaVersion: 1,
      kind: 'resource-group.create',
      reason: `Groupe ${group.key}`,
      sectionId: world.sections[group.sectionKey].id,
      code: group.code,
      slotIds: group.machineKeys.map(key => world.machines[key].slotId),
    })
    world.resourceGroups[group.key] = { id: created.groupId, sectionKey: group.sectionKey }
  }
  for (const workforce of manifest.workforcePools) {
    const created = await creerEffectifAdmin(pool, commandBase(world.adminId, at, `Effectif ${workforce.key}`), {
      schemaVersion: 1,
      kind: 'workforce.create',
      reason: `Effectif ${workforce.key}`,
      sectionId: world.sections[workforce.ownerSectionKey].id,
      code: workforce.code,
      windows: manifest.staffingWindows.filter(window => window.poolKey === workforce.key).map(window => ({
        startAt: localToIso(manifest, window.startLocal),
        endAt: localToIso(manifest, window.endLocal),
        headcount: window.headcount,
      })),
    })
    world.pools[workforce.key] = { id: created.poolId, ownerSectionKey: workforce.ownerSectionKey }
    for (const sectionKey of workforce.sharedSectionKeys) {
      await partagerEffectifAdmin(pool, commandBase(world.adminId, at, `Partage ${workforce.key} vers ${sectionKey}`), {
        schemaVersion: 1,
        kind: 'workforce.share',
        reason: `Partage ${workforce.key} vers ${sectionKey}`,
        poolId: created.poolId,
        sectionId: world.sections[sectionKey].id,
      })
    }
  }
  for (const maintenance of manifest.maintenances) {
    await ajouterExceptionCalendrierAdmin(pool, commandBase(world.adminId, at, maintenance.label), {
      schemaVersion: 1,
      kind: 'calendar.exception',
      reason: maintenance.label,
      calendarId: world.machines[maintenance.machineKey].calendarId,
      exception: {
        kind: maintenance.kind,
        startAt: maintenance.startAt,
        endAt: maintenance.endAt,
        label: maintenance.label,
      },
    })
  }
  for (const routing of manifest.routings) {
    const draft = await enregistrerBrouillonGammeAdmin(pool, commandBase(world.adminId, at, `Brouillon ${routing.key}`), {
      schemaVersion: 1,
      kind: 'routing.draft',
      reason: `Brouillon ${routing.key}`,
      siteId: world.siteId,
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
        groupIds: [world.resourceGroups[step.resourceGroupKey].id],
        workforce: [{ poolId: world.pools[step.workforcePoolKey].id, ...step.workforce }],
        predecessors: step.predecessors,
      })),
    })
    const published = await publierGammeAdmin(pool, commandBase(world.adminId, at, `Publication ${routing.key}`), {
      schemaVersion: 1,
      kind: 'routing.publish',
      reason: `Publication ${routing.key}`,
      routingId: draft.routingId,
      expectedVersion: draft.lockVersion,
    })
    world.routings[routing.key] = {
      routingId: published.routingId,
      articleRevisionId: published.articleRevisionId,
    }
  }
  let releasedOperations = 0
  for (const order of manifest.workOrders) {
    const routing = world.routings[order.routingKey]
    const created = await creerOFAdmin(pool, commandBase(world.adminId, at, `Création ${order.reference}`), {
      schemaVersion: 1,
      kind: 'work-order.create',
      reason: `Création ${order.reference}`,
      sectionId: world.sections[order.sectionKey].id,
      articleRevisionId: routing.articleRevisionId,
      quantity: order.quantity,
      unit: order.unit,
      dueAt: order.dueAt,
      externalRef: { source: 'ATELIER', number: order.reference },
      urgency: order.urgency ?? undefined,
    })
    const released = await libererOFAdmin(pool, commandBase(world.adminId, at, `Libération ${order.reference}`), {
      schemaVersion: 1,
      kind: 'work-order.release',
      reason: `Libération ${order.reference}`,
      workOrderId: created.workOrderId,
      expectedVersion: created.version,
      confirmation: true,
    })
    releasedOperations += released.operationIds.length
    world.orders[order.key] = {
      orderId: created.workOrderId,
      operationIds: released.operationIds,
      sectionKey: order.sectionKey,
      routingKey: order.routingKey,
    }
  }
  if (releasedOperations !== manifest.cardinalities.operations) {
    throw new Error(`opérations libérées ${releasedOperations} au lieu de ${manifest.cardinalities.operations}`)
  }
}

async function engageAtelierPlan(pool, world, manifest, timeBudgetSeconds) {
  const segments = await scheduleAtelier(pool, world, manifest, timeBudgetSeconds)
  if (segments.length !== manifest.cardinalities.operations) {
    throw new Error(`segments ATELIER ${segments.length} au lieu de ${manifest.cardinalities.operations}`)
  }
  const originMs = Date.parse(manifest.origin)
  for (const sectionKey of ['A', 'B']) {
    const actorId = world.schedulers[sectionKey]
    const context = await contextFor(pool, world, manifest, sectionKey, timeBudgetSeconds)
    await engagerVersionInitiale(pool, {
      sectionId: world.sections[sectionKey].id,
      acteurId: actorId,
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      motif: `Plan initial PERF-02 ATELIER ${sectionKey}`,
      segments: segments.filter(segment => segment.sectionKey === sectionKey).map(segment => ({
        operationId: segment.operationId,
        slotId: segment.slotId,
        startAt: new Date(originMs + segment.start * 1000),
        endAt: new Date(originMs + segment.end * 1000),
        phases: segment.phases,
      })),
      contexte: context,
    })
  }
  const lockCandidates = segments
    .filter(segment => !['OF-1', 'OF-2'].includes(segment.orderKey))
    .filter(segment => segment.phases.setup === segment.baseSetupSeconds)
    .filter(segment => segment.end - segment.start === segment.remainingSeconds)
    .slice(0, manifest.lockCount)
  if (lockCandidates.length !== manifest.lockCount) {
    throw new Error(`ATELIER : ${lockCandidates.length} verrous cohérents disponibles au lieu de ${manifest.lockCount}`)
  }
  for (const segment of lockCandidates) {
    const context = await contextFor(pool, world, manifest, segment.sectionKey, timeBudgetSeconds)
    await poserVerrou(pool, {
      sectionId: world.sections[segment.sectionKey].id,
      operationId: segment.operationId,
      versionAttendue: 1,
      contexte: context,
      acteurId: world.schedulers[segment.sectionKey],
      correlationId: crypto.randomUUID(),
      cleIdempotence: crypto.randomUUID(),
      motif: `Verrou initial PERF-02 ATELIER ${segment.operationId}`,
    })
  }
  return { segments, locks: lockCandidates.length }
}

async function independentCounts(pool, world) {
  const sectionIds = Object.values(world.sections).map(section => section.id)
  const result = await pool.query(`SELECT
    (SELECT count(*)::int FROM resource WHERE section_id = ANY($1::uuid[])) AS resources,
    (SELECT count(*)::int FROM work_order WHERE section_id = ANY($1::uuid[])) AS "workOrders",
    (SELECT count(*)::int FROM work_order_operation o JOIN work_order w ON w.id = o.work_order_id WHERE w.section_id = ANY($1::uuid[])) AS operations,
    (SELECT count(*)::int FROM plan_segment_active WHERE section_id = ANY($1::uuid[])) AS segments`, [sectionIds])
  return result.rows[0]
}

async function sectionCounts(pool, sectionId) {
  const result = await pool.query(`SELECT
    (SELECT count(*)::int FROM work_order WHERE section_id = $1) AS "workOrders",
    (SELECT count(*)::int FROM work_order_operation o JOIN work_order w ON w.id = o.work_order_id WHERE w.section_id = $1) AS operations,
    (SELECT count(*)::int FROM plan_segment_active WHERE section_id = $1) AS segments`, [sectionId])
  return result.rows[0]
}

export async function prepareAtelierPerformanceStack({ pool, baseURL, variant, sectionKey = 'A', initialBudgetSeconds = 90 }) {
  if (!['A', 'B'].includes(sectionKey)) throw new Error('--section-key attend A ou B pour ATELIER')
  const manifest = generateAtelierManifest(42, variant)
  const originMs = Date.parse(manifest.origin)
  const adminPassword = randomBytes(24).toString('base64url')
  const schedulerPassword = randomBytes(24).toString('base64url')
  const admin = await amorcerInstallation(pool, {
    email: `admin-perf-atelier-${variant}@example.invalid`,
    displayName: 'Administrateur PERF ATELIER fictif',
    password: adminPassword,
    siteCode: `PERF-ATELIER-${variant}`.toUpperCase(),
    timezone: manifest.timezone,
    correlationId: crypto.randomUUID(),
    at: new Date(originMs),
  })
  const world = {
    siteId: admin.siteId,
    adminId: admin.userId,
    schedulerPassword,
    sections: {},
    schedulers: {},
    machines: {},
    resourceGroups: {},
    pools: {},
    routings: {},
    orders: {},
  }
  await loadAtelierReferences(pool, world, manifest)
  const engaged = await engageAtelierPlan(pool, world, manifest, initialBudgetSeconds)
  const counts = await independentCounts(pool, world)
  const expected = {
    resources: manifest.cardinalities.machines,
    workOrders: manifest.cardinalities.workOrders,
    operations: manifest.cardinalities.operations,
    segments: manifest.cardinalities.operations,
  }
  if (JSON.stringify(counts) !== JSON.stringify(expected)) {
    throw new Error(`cardinalités persistées ${JSON.stringify(counts)} différentes de ${JSON.stringify(expected)}`)
  }
  const selected = world.sections[sectionKey]
  const selectedCounts = await sectionCounts(pool, selected.id)
  const sessionCookie = await schedulerSession(baseURL, `perf-atelier-${sectionKey.toLowerCase()}@example.invalid`, schedulerPassword)
  return {
    env: {
      MESPA_URL: baseURL,
      MESPA_PERF_SECTION: selected.id,
      MESPA_PERF_ACTOR_ID: world.schedulers[sectionKey],
      MESPA_PERF_PROFILE_ID: selected.profileId,
      MESPA_PERF_HORIZON_SECONDS: String(manifest.horizonSeconds),
      MESPA_PERF_EXPECTED_OPERATIONS: String(selectedCounts.operations),
      MESPA_PERF_EXPECTED_SEGMENTS: String(selectedCounts.segments),
      MESPA_PERF_PROFILE_OPERATIONS: String(manifest.cardinalities.operations),
      MESPA_PERF_PROFILE_SEGMENTS: String(manifest.cardinalities.operations),
      MESPA_PERF_SECTION_KEY: sectionKey,
      MESPA_PERF_SECTION_COUNT: '2',
      MESPA_PERF_FROM: manifest.origin,
      MESPA_PERF_TO: new Date(originMs + manifest.horizonSeconds * 1000).toISOString(),
      MESPA_SESSION_COOKIE: sessionCookie,
    },
    profile: 'ATELIER',
    variant,
    seed: 42,
    generatorVersion: manifest.generatorVersion,
    sha256: manifest.sha256,
    sectionKey,
    sectionCardinalities: selectedCounts,
    cardinalities: counts,
    locks: engaged.locks,
    initialSimulationId: null,
    initialPlan: {
      mode: 'gammes-figees-verifiees',
      simulationId: null,
      segmentCount: engaged.segments.length,
      locks: engaged.locks,
    },
  }
}
