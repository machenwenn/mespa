import { SchedulingProfileDefinition, SimulationInput } from './aps.js'
import { canonicalize, fingerprint } from './canonical.js'

export const SIMULATION_SNAPSHOT_VERSION = 2 as const

export type CodeErreurSimulationInput =
  | 'invalid-input'
  | 'snapshot-version-stale'
  | 'reference-invalid'
  | 'cycle-invalid'

export class ErreurSimulationInput extends Error {
  constructor(readonly code: CodeErreurSimulationInput, message: string) {
    super(message)
    this.name = 'ErreurSimulationInput'
  }
}

const CLES_DATE = new Set([
  'referenceDate',
  'dueDate',
  'createdAt',
  'releasedAt',
  'validUntil',
  'observedAt',
  'earliestStart',
  'deadline',
  'remainingValidatedAt',
  'validatedAt',
  'workStartedAt',
  'completedAt',
  'startAt',
  'endAt',
  'from',
  'to',
])
const CLES_ORDRE_PRESERVE = new Set(['priorities', 'levels', 'hypotheses', 'changes'])

function normaliserValeur(valeur: unknown, cle = ''): unknown {
  if (valeur === undefined) return undefined
  if (Array.isArray(valeur)) {
    const elements = valeur.map(element => normaliserValeur(element) ?? null)
    if (!CLES_ORDRE_PRESERVE.has(cle)) {
      elements.sort((a, b) => canonicalize(a).localeCompare(canonicalize(b)))
    }
    return elements
  }
  if (valeur !== null && typeof valeur === 'object') {
    const resultat: Record<string, unknown> = {}
    for (const key of Object.keys(valeur).sort()) {
      const normalise = normaliserValeur((valeur as Record<string, unknown>)[key], key)
      if (normalise !== undefined) resultat[key] = normalise
    }
    return resultat
  }
  if (typeof valeur === 'string' && CLES_DATE.has(cle)) {
    const ms = Date.parse(valeur)
    if (!Number.isFinite(ms)) throw new ErreurSimulationInput('invalid-input', `date invalide pour ${cle}`)
    return new Date(ms).toISOString()
  }
  return valeur
}

export function normaliserSimulationInput(entree: SimulationInput): SimulationInput {
  return normaliserValeur(entree) as SimulationInput
}

export function consoliderPredecesseurs(entree: SimulationInput): SimulationInput {
  const operations = new Map(entree.operations.map(operation => [operation.id, operation]))
  return {
    ...entree,
    operations: entree.operations.map(operation => {
      const predecessor = operation.predecessorId ? operations.get(operation.predecessorId) : undefined
      const predecessors = operation.predecessors.length > 0 || !operation.predecessorId
        ? operation.predecessors
        : [{
            operationId: operation.predecessorId,
            minDelaySeconds: operation.minDelaySeconds,
            maxDelaySeconds: operation.maxDelaySeconds,
            completedAt: predecessor?.completedAt,
          }]
      return {
        ...operation,
        predecessorId: undefined,
        minDelaySeconds: 0,
        maxDelaySeconds: undefined,
        predecessors,
      }
    }),
  }
}

export function lireSimulationInput(payload: unknown): SimulationInput {
  const resultat = SimulationInput.safeParse(payload)
  if (!resultat.success) {
    throw new ErreurSimulationInput('invalid-input', `photographie APS invalide : ${resultat.error.issues.map(issue => issue.message).join(' ; ')}`)
  }
  return consoliderPredecesseurs(resultat.data)
}

function exiger(condition: boolean, message: string): asserts condition {
  if (!condition) throw new ErreurSimulationInput('reference-invalid', message)
}

export function validerCoherenceSimulationInput(entree: SimulationInput): void {
  const sections = new Map(entree.sections.map(section => [section.id, section]))
  exiger(sections.size === entree.sections.length, 'sections dupliquées')
  const ressources = new Map(entree.resources.map(resource => [resource.id, resource]))
  const slots = new Map(entree.resources.flatMap(resource => resource.slots.map(slot => [slot.id, { slot, resource }] as const)))
  const pools = new Map(entree.workforcePools.map(pool => [pool.id, pool]))
  const orders = new Map(entree.workOrders.map(order => [order.id, order]))
  const operations = new Map(entree.operations.map(operation => [operation.id, operation]))
  exiger(operations.size === entree.operations.length, 'opérations dupliquées')
  exiger(orders.size === entree.workOrders.length, 'OF dupliqués')

  for (const order of entree.workOrders) {
    exiger(sections.has(order.sectionId), `section absente pour l’OF ${order.id}`)
  }
  for (const resource of entree.resources) {
    exiger(sections.has(resource.sectionId), `section absente pour la ressource ${resource.id}`)
  }
  for (const operation of entree.operations) {
    const order = orders.get(operation.orderId)
    exiger(order !== undefined, `OF absent pour l’opération ${operation.id}`)
    for (const slotId of operation.eligibleSlotIds) {
      const cible = slots.get(slotId)
      exiger(cible !== undefined, `slot ${slotId} absent pour ${operation.id}`)
      exiger(cible.resource.sectionId === order.sectionId, `slot ${slotId} hors section pour ${operation.id}`)
    }
    const workforcePoolIds = new Set<string>()
    for (const besoin of operation.workforceNeeds) {
      exiger(pools.has(besoin.poolId), `groupe ${besoin.poolId} absent pour ${operation.id}`)
      exiger(!workforcePoolIds.has(besoin.poolId), `groupe ${besoin.poolId} dupliqué pour ${operation.id}`)
      workforcePoolIds.add(besoin.poolId)
    }
    for (const predecessor of operation.predecessors) {
      exiger(
        operations.has(predecessor.operationId) || entree.externalBounds?.some(bound => bound.operationId === operation.id && bound.predecessorOperationId === predecessor.operationId) === true,
        `prédécesseur ${predecessor.operationId} absent pour ${operation.id}`,
      )
      if (predecessor.maxDelaySeconds !== undefined) {
        exiger(predecessor.maxDelaySeconds >= predecessor.minDelaySeconds, `délai maximal inférieur au délai minimal pour ${operation.id}`)
      }
    }
    if (operation.completedAt) {
      exiger(Date.parse(operation.completedAt) <= Date.parse(entree.referenceDate), `opération ${operation.id} terminée après la référence`)
    }
  }

  const visite = new Map<string, number>()
  const visiter = (operationId: string): void => {
    const etat = visite.get(operationId) ?? 0
    exiger(etat !== 1, `cycle de précédence détecté sur ${operationId}`)
    if (etat === 2) return
    visite.set(operationId, 1)
    for (const predecessor of operations.get(operationId)?.predecessors ?? []) {
      if (operations.has(predecessor.operationId)) visiter(predecessor.operationId)
    }
    visite.set(operationId, 2)
  }
  for (const operationId of operations.keys()) visiter(operationId)

  for (const pool of entree.workforcePools) {
    const windows = pool.windows
      .map(window => ({ start: Date.parse(window.from), end: Date.parse(window.to) }))
      .sort((a, b) => a.start - b.start || a.end - b.end)
    for (let index = 0; index < windows.length; index += 1) {
      const window = windows[index]!
      exiger(Number.isFinite(window.start) && Number.isFinite(window.end) && window.end > window.start, `plage d’effectif invalide pour ${pool.id}`)
      if (index > 0) exiger(window.start >= windows[index - 1]!.end, `chevauchement ambigu des plages d’effectif pour ${pool.id}`)
    }
  }
  for (const commitment of entree.externalCommitments ?? []) {
    const commitmentPools = new Set<string>()
    for (const besoin of commitment.workforceNeeds ?? []) {
      exiger(pools.has(besoin.poolId) && commitment.poolIds.includes(besoin.poolId), `groupe ${besoin.poolId} hors périmètre pour ${commitment.operationId}`)
      exiger(!commitmentPools.has(besoin.poolId), `groupe ${besoin.poolId} dupliqué pour ${commitment.operationId}`)
      commitmentPools.add(besoin.poolId)
    }
    const besoinPositif = (commitment.workforceNeeds ?? []).some(besoin => besoin.setup + besoin.startup + besoin.run > 0)
    if (besoinPositif) {
      exiger(commitment.phases !== undefined, `répartition de phases absente pour l’engagement externe ${commitment.operationId}`)
    }
    if (commitment.phases) {
      const phases = commitment.phases
      const total = phases.setup + phases.startup + phases.run + phases.unallocated
      const duration = (Date.parse(commitment.endAt) - Date.parse(commitment.startAt)) / 1000
      exiger(total === duration, `répartition de phases incohérente pour l’engagement externe ${commitment.operationId}`)
      exiger(phases.setup === (commitment.setupSeconds ?? 0), `réglage incohérent pour l’engagement externe ${commitment.operationId}`)
    }
  }
  for (const calendar of entree.calendars) {
    const cycles = new Map(calendar.cycles.map(cycle => [cycle.id, cycle]))
    for (const assignment of calendar.assignments) {
      exiger(assignment.calendarId === calendar.id, `affectation ${assignment.id} rattachée à un autre calendrier`)
      exiger(cycles.has(assignment.cycleId), `cycle ${assignment.cycleId} absent`)
      exiger(assignment.resourceId !== undefined || assignment.poolId !== undefined, `affectation ${assignment.id} sans cible`)
      if (assignment.resourceId) exiger(ressources.has(assignment.resourceId), `ressource ${assignment.resourceId} absente`)
      if (assignment.poolId) exiger(pools.has(assignment.poolId), `groupe ${assignment.poolId} absent`)
      exiger(Date.parse(assignment.to) > Date.parse(assignment.from), `affectation ${assignment.id} de durée nulle`)
    }
    for (const exception of calendar.exceptions) {
      exiger(Date.parse(exception.endAt) > Date.parse(exception.startAt), `exception ${exception.id} de durée nulle`)
    }
  }
  for (const lock of entree.locks) {
    exiger(operations.has(lock.operationId), `verrou ${lock.id} sur une opération absente`)
    exiger(Date.parse(lock.endAt) > Date.parse(lock.startAt), `verrou ${lock.id} de durée nulle`)
  }
  for (const bound of entree.externalBounds ?? []) {
    exiger(operations.has(bound.operationId), `borne externe ${bound.id} sur une opération absente`)
    if (bound.maxDelaySeconds !== undefined) exiger(bound.maxDelaySeconds >= bound.minDelaySeconds, `borne externe ${bound.id} incohérente`)
  }
  for (const rule of entree.setupRules ?? []) {
    exiger(sections.has(rule.sectionId), `règle de réglage ${rule.id} hors section`)
  }
  const referenceMs = Date.parse(entree.referenceDate)
  const horizonMs = referenceMs + entree.horizonSeconds * 1000
  for (const hypothesis of entree.parameters.hypotheses) {
    if (hypothesis.kind === 'breakdown' || hypothesis.kind === 'overtime') {
      exiger(hypothesis.resourceId !== undefined && ressources.has(hypothesis.resourceId), `ressource absente pour l’hypothèse ${hypothesis.id}`)
      exiger(hypothesis.startAt !== undefined && hypothesis.endAt !== undefined, `bornes absentes pour l’hypothèse ${hypothesis.id}`)
      const start = Date.parse(hypothesis.startAt)
      const end = Date.parse(hypothesis.endAt)
      exiger(start >= referenceMs && end > start && end <= horizonMs, `bornes hors horizon pour l’hypothèse ${hypothesis.id}`)
    } else if (hypothesis.kind === 'urgency') {
      const order = orders.get(hypothesis.workOrderId ?? '')
      exiger(order !== undefined && order.selected !== false, `OF absent ou non sélectionné pour l’hypothèse ${hypothesis.id}`)
      exiger(hypothesis.weight !== undefined, `poids absent pour l’hypothèse ${hypothesis.id}`)
      exiger(!hypothesis.validUntil || Date.parse(hypothesis.validUntil) > referenceMs, `urgence expirée pour l’hypothèse ${hypothesis.id}`)
    } else {
      exiger(false, `type d’hypothèse ${hypothesis.kind} non accepté en v2`)
    }
  }

  try {
    new Intl.DateTimeFormat('fr-FR', { timeZone: entree.timezone }).format(new Date(0))
  } catch {
    throw new ErreurSimulationInput('reference-invalid', `fuseau ${entree.timezone} inconnu`)
  }
}

export function validerSimulationInputCourante(payload: unknown): SimulationInput {
  const entree = normaliserSimulationInput(lireSimulationInput(payload))
  if (entree.snapshotVersion !== SIMULATION_SNAPSHOT_VERSION) {
    throw new ErreurSimulationInput('snapshot-version-stale', 'un recalcul avec une photographie SNP-02 v2 est requis')
  }
  exiger(entree.sourceRevision !== undefined, 'révision de planning absente')
  exiger(entree.horizonSeconds >= 60 && entree.horizonSeconds <= 90 * 24 * 3600, 'horizon hors limites pour une photographie v2')
  exiger(entree.parameters.hypotheses.length <= 20, 'nombre d’hypothèses hors limites pour une photographie v2')
  exiger(entree.activeSegments !== undefined, 'segments actifs absents')
  exiger(entree.externalCommitments !== undefined, 'engagements externes absents')
  exiger(entree.externalBounds !== undefined, 'bornes externes absentes')
  exiger(entree.setupRules !== undefined, 'règles de réglage absentes')
  exiger(entree.diagnostics !== undefined, 'diagnostics absents')
  exiger(entree.scenarioDiff !== undefined, 'diff de scénario absent')
  exiger(entree.sections.every(section => section.zones !== undefined), 'zones de stabilité absentes')
  for (const section of entree.sections) {
    const profil = SchedulingProfileDefinition.safeParse({
      code: section.code,
      priorities: section.priorities.map(criterion => ({ ...criterion, enabled: criterion.enabled ?? true })),
      objective: entree.parameters.objective,
      zones: section.zones,
    })
    if (!profil.success) exiger(false, `profil de section invalide : ${profil.error.issues.map(issue => issue.message).join(' ; ')}`)
  }
  exiger(entree.workOrders.every(order => order.urgency?.weight === undefined || Number.isInteger(order.urgency.weight)), 'poids d’urgence non entier')
  exiger(entree.resources.every(resource => resource.slots.every(slot => slot.windows !== undefined)), 'calendrier résolu absent')
  exiger(entree.externalCommitments.every(commitment => commitment.durationSeconds !== undefined && commitment.workforceNeeds !== undefined && commitment.setupSeconds !== undefined && commitment.interruptible !== undefined && commitment.eligibleSlotIds !== undefined && commitment.started !== undefined && commitment.createdAt !== undefined && commitment.windows !== undefined), 'engagement externe incomplet')
  exiger(entree.workOrders.every(order => order.selected !== undefined && order.snapshotId !== undefined && order.routingId !== undefined && order.routingVersion !== undefined && order.releasedAt !== undefined), 'version de libération absente')
  const selection = entree.workOrders.filter(order => order.selected).map(order => order.id).sort()
  if (entree.selection === undefined) {
    exiger(selection.length === entree.workOrders.length, 'sélection implicite incohérente')
  } else {
    exiger(new Set(entree.selection).size === entree.selection.length, 'sélection dupliquée')
    exiger(canonicalize(selection) === canonicalize([...entree.selection].sort()), 'sélection et OF candidats incohérents')
  }
  validerCoherenceSimulationInput(entree)
  return entree
}

function donneesMetier(entree: SimulationInput): Record<string, unknown> {
  const normalise = normaliserSimulationInput(entree)
  return {
    snapshotVersion: normalise.snapshotVersion,
    sourceRevision: normalise.sourceRevision,
    selection: normalise.selection,
    referenceDate: normalise.referenceDate,
    timezone: normalise.timezone,
    horizonSeconds: normalise.horizonSeconds,
    sections: normalise.sections,
    workOrders: normalise.workOrders,
    operations: normalise.operations,
    quantityConversions: normalise.quantityConversions ?? [],
    resources: normalise.resources,
    calendars: normalise.calendars,
    workforcePools: normalise.workforcePools,
    locks: normalise.locks,
    planVersions: normalise.planVersions,
    activeSegments: normalise.activeSegments ?? [],
    externalCommitments: normalise.externalCommitments ?? [],
    externalBounds: normalise.externalBounds ?? [],
    setupRules: normalise.setupRules ?? [],
    diagnostics: normalise.diagnostics ?? [],
  }
}

export function empreinteMetierSimulation(entree: SimulationInput): string {
  return fingerprint(normaliserValeur(donneesMetier(entree)))
}

export function empreinteParametresSimulation(entree: SimulationInput): string {
  const normalise = normaliserSimulationInput(entree)
  return fingerprint(normaliserValeur({
    seed: normalise.parameters.seed,
    threads: normalise.parameters.threads,
    timeBudgetSeconds: normalise.parameters.timeBudgetSeconds,
    deterministicTimeBudget: normalise.parameters.deterministicTimeBudget,
    objective: normalise.parameters.objective,
    hypotheses: normalise.parameters.hypotheses,
    parentSimulationId: normalise.parameters.parentSimulationId,
    engine: normalise.engine,
  }))
}

export function empreinteStockageSimulation(entree: SimulationInput): string {
  return fingerprint(normaliserValeur({
    inputId: entree.inputId,
    correlationId: entree.correlationId,
    businessFingerprint: empreinteMetierSimulation(entree),
    parametersFingerprint: empreinteParametresSimulation(entree),
    scenarioDiff: entree.scenarioDiff,
  }))
}
