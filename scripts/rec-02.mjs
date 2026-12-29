import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  DEFAULT_OBJECTIVE_LEVELS,
  DEFAULT_PRIORITY_CRITERIA,
  SimulationInput,
  fingerprint,
} from '../packages/contracts/dist/index.js'
import {
  comparerIndicateursDetaille,
  comparerOperations,
  calculerIndicateurs,
  construireReference,
  verifierPlan,
} from '../packages/domain/dist/index.js'
import { contexteDomainDepuisPhotographie } from '../packages/persistence/dist/index.js'
import { resoudre } from '../solver/adapter/dist/index.js'
import { construireCasSolveur } from '../apps/worker/dist/simulation.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const NAMESPACE = '6f1632d4-92f7-4f6f-9f32-9f32a42e0031'
const HORIZON = 86400
const ORIGINS = ['2027-01-11T00:00:00.000Z', '2027-01-12T00:00:00.000Z']

function uuid(key) {
  const hash = createHash('sha256').update(`${NAMESPACE}:${key}`).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

function iso(originMs, seconds) {
  return new Date(originMs + seconds * 1000).toISOString()
}

export function createRec02Input(dayIndex) {
  if (![0, 1].includes(dayIndex)) throw new RangeError('jour REC-02 attendu : 0 ou 1')
  const origin = ORIGINS[dayIndex]
  const originMs = Date.parse(origin)
  const sectionId = uuid(`day:${dayIndex}:section`)
  const profileId = uuid(`day:${dayIndex}:profile`)
  const poolId = uuid(`day:${dayIndex}:pool`)
  const slot1 = uuid(`day:${dayIndex}:slot:1`)
  const slot2 = uuid(`day:${dayIndex}:slot:2`)
  const orderIds = ['A', 'B', 'C'].map(code => uuid(`day:${dayIndex}:order:${code}`))
  const orderByCode = new Map(['A', 'B', 'C'].map((code, index) => [code, orderIds[index]]))
  const urgentCode = dayIndex === 0 ? 'A' : 'B'
  const workOrders = ['A', 'B', 'C'].map((code, index) => ({
    id: orderByCode.get(code),
    sectionId,
    state: 'RELEASED',
    quantity: 10,
    unit: 'piece',
    dueDate: iso(originMs, [14, 18, 20][index] * 3600),
    urgency: code === urgentCode ? {
      declared: true,
      motive: `Urgence fictive REC-02 jour ${dayIndex + 1}`,
      validUntil: iso(originMs, HORIZON),
      weight: 5,
    } : { declared: false },
    createdAt: origin,
    selected: true,
    snapshotId: uuid(`day:${dayIndex}:snapshot:${code}`),
    routingId: uuid(`day:${dayIndex}:routing:${code}`),
    routingVersion: 1,
    releasedAt: origin,
  }))
  const definitions = [
    { key: 'A1', order: 'A', step: 1, run: 5400, setup: 600, setupKey: dayIndex === 0 ? 'FAM-A' : 'FAM-B', slots: [slot1], earliest: 8 * 3600, due: 14 * 3600 },
    { key: 'A2', order: 'A', step: 2, run: 1800, setup: 600, setupKey: dayIndex === 0 ? 'FAM-B' : 'FAM-A', slots: [slot1], earliest: 6 * 3600, due: 14 * 3600, predecessor: 'A1' },
    { key: 'B1', order: 'B', step: 1, run: 3600, setup: 300, setupKey: 'FAM-A', slots: [slot1, slot2], earliest: 6 * 3600, due: 18 * 3600 },
    { key: 'B2', order: 'B', step: 2, run: 1800, setup: 300, setupKey: 'FAM-B', slots: [slot1, slot2], earliest: 6 * 3600, due: 18 * 3600, predecessor: 'B1' },
    { key: 'C1', order: 'C', step: 1, run: 3600, setup: 0, setupKey: 'FAM-A', slots: [slot2], earliest: 6 * 3600, due: 20 * 3600 },
  ]
  const operations = definitions.map(definition => ({
    id: uuid(`day:${dayIndex}:operation:${definition.key}`),
    orderId: orderByCode.get(definition.order),
    label: `Operation fictive ${definition.key} jour ${dayIndex + 1}`,
    phaseDurations: { setup: definition.setup, startup: 0, run: definition.run },
    quantityReference: 10,
    quantityReferenceUnit: 'piece',
    rawTimeSeconds: definition.run,
    efficiencyRatio: 1,
    interruptible: false,
    setupKey: definition.setupKey,
    earliestStart: iso(originMs, definition.earliest),
    deadline: iso(originMs, definition.due),
    predecessors: definition.predecessor ? [{
      operationId: uuid(`day:${dayIndex}:operation:${definition.predecessor}`),
      minDelaySeconds: 0,
      maxDelaySeconds: HORIZON,
    }] : [],
    minDelaySeconds: 0,
    pauseRule: 'AUCUNE',
    eligibleSlotIds: definition.slots,
    workforceNeeds: [{ poolId, setup: definition.setup > 0 ? 1 : 0, startup: 0, run: 1 }],
    started: false,
  }))
  const slot1Windows = dayIndex === 0
    ? [{ from: iso(originMs, 6 * 3600), to: iso(originMs, 8 * 3600) }, { from: iso(originMs, 10 * 3600), to: iso(originMs, 22 * 3600) }]
    : [{ from: iso(originMs, 6 * 3600), to: iso(originMs, 22 * 3600) }]
  return {
    schemaVersion: 1,
    snapshotVersion: 2,
    inputId: uuid(`day:${dayIndex}:input`),
    correlationId: uuid(`day:${dayIndex}:correlation`),
    referenceDate: origin,
    timezone: 'Europe/Paris',
    horizonSeconds: HORIZON,
    sourceRevision: { planVersion: 0, planVersionId: null },
    selection: orderIds,
    sections: [{
      id: sectionId,
      code: `REC-02-J${dayIndex + 1}`,
      profileId,
      profileVersion: 1,
      priorities: DEFAULT_PRIORITY_CRITERIA.map(criterion => ({ ...criterion })),
      zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 1 },
    }],
    workOrders,
    operations,
    resources: [
      {
        id: uuid(`day:${dayIndex}:resource:1`),
        sectionId,
        code: 'M-REC-1',
        slots: [{ id: slot1, label: 'Slot REC 1', initialSetupKey: 'FAM-A', windows: slot1Windows }],
      },
      {
        id: uuid(`day:${dayIndex}:resource:2`),
        sectionId,
        code: 'M-REC-2',
        slots: [{
          id: slot2,
          label: 'Slot REC 2',
          initialSetupKey: 'FAM-A',
          windows: [{ from: iso(originMs, 6 * 3600), to: iso(originMs, 22 * 3600) }],
        }],
      },
    ],
    calendars: [],
    workforcePools: [{
      id: poolId,
      sectionId,
      code: 'EQUIPE-REC',
      windows: [
        { from: iso(originMs, 6 * 3600), to: iso(originMs, 12 * 3600), headcount: 1 },
        { from: iso(originMs, 12 * 3600), to: iso(originMs, 13 * 3600), headcount: 0 },
        { from: iso(originMs, 13 * 3600), to: iso(originMs, 22 * 3600), headcount: 1 },
      ],
    }],
    locks: [],
    planVersions: [],
    activeSegments: [],
    externalCommitments: [],
    externalBounds: [],
    setupRules: [],
    diagnostics: [],
    scenarioDiff: { baseBusinessFingerprint: '0'.repeat(64), changes: [] },
    parameters: {
      seed: 42,
      threads: 1,
      timeBudgetSeconds: 10,
      objective: { levels: DEFAULT_OBJECTIVE_LEVELS.map(level => ({ ...level })) },
      hypotheses: [],
    },
    engine: { solver: 'cpsat', model: 'mespa-industrial-v1', profile: `REC-02-J${dayIndex + 1}`, chargeRule: 'CHG-02-rationnel-v1' },
  }
}

function indicators(context, segments, referenceSegments) {
  return calculerIndicateurs({
    operations: context.operations,
    segments,
    segmentsReference: referenceSegments,
    fenetre: { debut: 0, fin: context.horizonSeconds },
    maintenantSeconds: 0,
    zones: context.zones,
  })
}

function orderComparisons(input, context, referenceSegments, optimizedSegments, differences, explanations) {
  return input.workOrders.map(order => {
    const operations = context.operations.filter(operation => operation.orderId === order.id)
    const operationIds = new Set(operations.map(operation => operation.id))
    const reference = referenceSegments.filter(segment => operationIds.has(segment.operationId))
    const optimized = optimizedSegments.filter(segment => operationIds.has(segment.operationId))
    const end = segments => segments.length > 0 ? Math.max(...segments.map(segment => segment.end)) : null
    const referenceEnd = end(reference)
    const optimizedEnd = end(optimized)
    const dueSeconds = operations.find(operation => operation.dueSeconds !== undefined)?.dueSeconds ?? null
    const changed = differences.filter(difference => difference.orderId === order.id && difference.statut !== 'inchang')
    return {
      orderId: order.id,
      manualInterventionsStatus: 'non exécuté',
      referenceEndSeconds: referenceEnd,
      optimizedEndSeconds: optimizedEnd,
      deliveryDeltaSeconds: referenceEnd === null || optimizedEnd === null ? null : optimizedEnd - referenceEnd,
      dueSeconds,
      referenceTardinessSeconds: referenceEnd === null || dueSeconds === null ? null : Math.max(0, referenceEnd - dueSeconds),
      optimizedTardinessSeconds: optimizedEnd === null || dueSeconds === null ? null : Math.max(0, optimizedEnd - dueSeconds),
      completeReference: referenceEnd !== null && operations.every(operation => reference.some(segment => segment.operationId === operation.id)),
      completeOptimized: optimizedEnd !== null && operations.every(operation => optimized.some(segment => segment.operationId === operation.id)),
      movedOperations: changed.filter(difference => difference.statut === 'deplace').length,
      addedSegments: changed.reduce((total, difference) => total + difference.segmentsAjoutes, 0),
      removedSegments: changed.reduce((total, difference) => total + difference.segmentsRetires, 0),
      differences: changed.map(difference => ({
        operationId: difference.operationId,
        status: difference.statut,
        deltaSeconds: difference.deltaSeconds,
        zone: difference.zone,
        addedSegments: difference.segmentsAjoutes,
        removedSegments: difference.segmentsRetires,
      })),
      optimizedExplanations: explanations.filter(explanation => explanation.id === order.id),
      manualInterventions: null,
    }
  })
}

export async function compareRec02Day(dayIndex, { pythonPath, budgetSeconds = 10 }) {
  const input = SimulationInput.parse(createRec02Input(dayIndex))
  const originMs = Date.parse(input.referenceDate)
  const domain = contexteDomainDepuisPhotographie(input, new Date(originMs)).contexte
  const reference = construireReference(domain)
  const referenceVerification = verifierPlan({ ...domain, segments: reference.segments })
  const cas = construireCasSolveur(input)
  if (cas.operations.length !== input.operations.length) throw new Error('le solveur ne reçoit pas toutes les opérations réelles')
  const solved = await resoudre(cas, {
    pythonPath,
    budgetSeconds,
    threads: 1,
    seed: 42,
    photographie: input,
    caseFingerprint: fingerprint(cas),
    checkedAt: new Date(originMs),
  })
  const result = solved.resultat
  const solverStatus = result?.status ?? solved.statut
  const verificationDecision = result?.verification?.decision ?? null
  const optimizedSegments = result?.segments?.map(segment => ({
    operationId: segment.operationId,
    slotId: segment.slotId,
    start: segment.start,
    end: segment.end,
    phases: segment.phases ?? undefined,
  })) ?? []
  const optimizedVerification = verifierPlan({ ...domain, segments: optimizedSegments })
  const differences = comparerOperations(reference.segments, optimizedSegments, domain.operations, domain.zones)
  const referenceIndicators = indicators(domain, reference.segments)
  const optimizedIndicators = indicators(domain, optimizedSegments, reference.segments)
  const hardViolations = [...referenceVerification.violations, ...optimizedVerification.violations]
  const comparable = solved.ok === true && ['OPTIMAL', 'FEASIBLE'].includes(solverStatus) && verificationDecision === 'ACCEPTED'
  const explanations = Array.isArray(result?.orderExplanations) ? result.orderExplanations : []
  return {
    day: dayIndex + 1,
    label: dayIndex === 0 ? 'panne-absence-urgence' : 'absence-urgence-changements-de-serie',
    inputId: input.inputId,
    referenceDate: input.referenceDate,
    timezone: input.timezone,
    seed: input.parameters.seed,
    horizonSeconds: input.horizonSeconds,
    synthetic: true,
    operationCountInput: input.operations.length,
    operationCountSolver: cas.operations.length,
    sourceRevision: input.sourceRevision,
    activeSegmentCount: input.activeSegments.length,
    planVersionCount: input.planVersions.length,
    engagementExecuted: false,
    zones: input.sections[0].zones,
    outage: dayIndex === 0 ? { slot: 'M-REC-1', startSeconds: 8 * 3600, endSeconds: 10 * 3600 } : null,
    absence: { startSeconds: 12 * 3600, endSeconds: 13 * 3600, headcount: 0 },
    urgencyOrderId: input.workOrders.find(order => order.urgency?.declared)?.id ?? null,
    setupKeys: [...new Set(input.operations.map(operation => operation.setupKey))].sort(),
    reference: {
      order: reference.ordre,
      unplaced: reference.unplaced,
      segments: reference.segments,
      segmentCount: reference.segments.length,
      verification: referenceVerification,
      indicators: referenceIndicators,
    },
    optimized: {
      solverStatus,
      verificationDecision,
      solverDetail: solved.detail ?? null,
      controllerVerification: result?.verification ?? solved.verification ?? null,
      segments: optimizedSegments,
      segmentCount: optimizedSegments.length,
      reservationCount: result?.reservations?.length ?? null,
      complete: result?.complete ?? null,
      verification: optimizedVerification,
      indicators: optimizedIndicators,
      objective: result?.objective ?? [],
      metrics: solved.metrics ?? null,
    },
    comparable,
    hardViolations,
    indicatorDeltas: comparerIndicateursDetaille(referenceIndicators, optimizedIndicators),
    orders: orderComparisons(input, domain, reference.segments, optimizedSegments, differences, explanations),
    manualInterventions: null,
    manualInterventionsStatus: 'non exécuté',
    industrialGainDeclared: false,
    industrialGainStatus: 'hors périmètre motivé : journées synthétiques non représentatives du site',
  }
}

function argument(args, name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}

export async function runRec02(args = process.argv.slice(2), env = process.env) {
  if (!env.MESPA_PYTHON) throw new Error('MESPA_PYTHON est requis pour les calculs CP-SAT réels')
  const commit = argument(args, '--commit', env.MESPA_TEST_COMMIT ?? '0000000000000000000000000000000000000000')
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('commit candidat à 40 caractères hexadécimaux requis')
  const budgetSeconds = Number(argument(args, '--budget-seconds', '10'))
  const days = []
  for (const dayIndex of [0, 1]) {
    days.push(await compareRec02Day(dayIndex, { pythonPath: env.MESPA_PYTHON, budgetSeconds }))
  }
  const hardFailure = days.some(day => !day.comparable || day.hardViolations.length > 0)
  const report = {
    schema: 'mespa-rec02-days-v1',
    mission: 'MES-031',
    case: 'REC-02',
    commit,
    createdAt: new Date().toISOString(),
    status: hardFailure ? 'échoué' : 'réussi',
    scope: 'Comparaison domaine et CP-SAT sur données synthétiques ; aucun engagement applicatif et aucune mesure de gain industriel.',
    python: env.MESPA_PYTHON,
    budgetSeconds,
    days,
    manualInterventions: null,
    manualInterventionsStatus: 'non exécuté',
    industrialGainDeclared: false,
    industrialGainStatus: 'hors périmètre motivé : aucune conclusion industrielle sur données synthétiques',
    pilotDecision: 'en attente',
  }
  const directory = resolve(argument(args, '--report-dir', join(ROOT, 'docs/recette/bilans')))
  mkdirSync(directory, { recursive: true })
  const path = join(directory, `rec-02-journees-${commit.slice(0, 12)}.json`)
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  return { report, path }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runRec02()
    console.log(JSON.stringify({ status: result.report.status, report: result.path }, null, 2))
    if (result.report.status !== 'réussi') process.exitCode = 2
  } catch (error) {
    console.error(`REC-02 échoué: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
