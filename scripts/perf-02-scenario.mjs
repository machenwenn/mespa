import pg from 'pg'

import { commanderDeplacement } from '../packages/domain/dist/index.js'
import {
  construirePhotographieDansTransaction,
  contexteDomainDepuisPhotographie,
  enTransaction,
} from '../packages/persistence/dist/index.js'
import { readFullPlan } from './perf-02.mjs'

const moveStates = new Map()

function iso(originMs, seconds) {
  return new Date(originMs + seconds * 1000).toISOString()
}

async function verifiedAlternative(plan, context) {
  const { env, sectionId } = context
  const debug = message => {
    if (env.MESPA_PERF_DEBUG === '1') console.error(`[PERF-02 scenario] ${message}`)
  }
  if (!env.MESPA_PERF_DATABASE_URL || !env.MESPA_PERF_ACTOR_ID) {
    throw new Error('MESPA_PERF_DATABASE_URL et MESPA_PERF_ACTOR_ID sont requis pour vérifier le scénario de déplacement')
  }
  const pool = new pg.Pool({ connectionString: env.MESPA_PERF_DATABASE_URL, max: 1 })
  try {
    const originMs = Date.parse(env.MESPA_PERF_FROM)
    const photo = await enTransaction(pool, transaction => construirePhotographieDansTransaction(transaction, {
      sectionId,
      acteurId: env.MESPA_PERF_ACTOR_ID,
      correlationId: crypto.randomUUID(),
      referenceDate: new Date(originMs),
      horizonSeconds: Number(env.MESPA_PERF_HORIZON_SECONDS),
      profileId: env.MESPA_PERF_PROFILE_ID,
      parameters: {
        seed: 42,
        threads: 1,
        timeBudgetSeconds: Number(env.MESPA_PERF_TIME_BUDGET_SECONDS ?? 60),
      },
      hypotheses: [],
      hypothesesCanonical: [],
    }))
    const { contexte, segmentsActifs } = contexteDomainDepuisPhotographie(photo.input, new Date(originMs))
    debug(`photographie lue: ${contexte.operations.length} opérations, ${segmentsActifs.length} segments`)
    const successorIds = new Set(contexte.operations.flatMap(operation =>
      (operation.predecessors ?? []).map(predecessor => predecessor.id),
    ))
    const apiOperations = new Map(plan.operations.map(operation => [operation.operationId, operation]))
    const candidates = contexte.operations.filter(operation => {
      const segments = segmentsActifs.filter(segment => segment.operationId === operation.id)
      const api = apiOperations.get(operation.id)
      return segments.length === 1 && api?.placed === true && api.operationState === 'PENDING' &&
        !successorIds.has(operation.id) && !operation.locked && !operation.started
    }).sort((left, right) =>
      (apiOperations.get(right.id)?.position ?? 0) - (apiOperations.get(left.id)?.position ?? 0) ||
      left.id.localeCompare(right.id),
    )
    const sessions = Number(env.MESPA_PERF_SESSIONS ?? 1)
    const sessionIndex = Number(env.MESPA_PERF_SESSION_INDEX ?? 0)
    const sessionCandidates = candidates.filter((_, index) => index % sessions === sessionIndex)
    debug(`${candidates.length} opérations candidates, ${sessionCandidates.length} pour la session ${sessionIndex}`)
    for (const [index, operation] of sessionCandidates.slice(0, 200).entries()) {
      debug(`candidat ${index + 1}: ${operation.id}`)
      const current = segmentsActifs.find(segment => segment.operationId === operation.id)
      const span = current.end - current.start
      const others = segmentsActifs.filter(segment => segment.slotId === current.slotId && segment.operationId !== operation.id)
      const starts = new Set([
        current.start + 60,
        current.start - 60,
        current.start + 3600,
        current.start - 3600,
        contexte.zones.limitedUntilSeconds,
      ])
      if (others.length > 0) {
        starts.add(Math.max(...others.map(segment => segment.end)))
        starts.add(Math.min(...others.map(segment => segment.start)) - span)
      }
      const slot = contexte.slots.find(candidate => candidate.id === current.slotId)
      for (const window of slot?.windows ?? []) {
        starts.add(window.start)
        starts.add(window.end - span)
      }
      const ordered = [...starts]
        .filter(start => Number.isSafeInteger(start) && start !== current.start && start >= 0 && start + span <= contexte.horizonSeconds)
        .sort((left, right) => Math.abs(left - current.start) - Math.abs(right - current.start) || left - right)
      debug(`candidat ${index + 1}: ${ordered.length} débuts à vérifier`)
      for (const start of ordered) {
        const forward = commanderDeplacement(contexte, segmentsActifs, operation.id, start)
        if (!forward.ok) continue
        const backward = commanderDeplacement(contexte, forward.segments, operation.id, current.start)
        if (!backward.ok) continue
        return {
          operationId: operation.id,
          originalStart: iso(originMs, current.start),
          alternativeStart: iso(originMs, start),
        }
      }
    }
    throw new Error('aucun déplacement alterné valide dans les deux sens sur le plan réel')
  } finally {
    await pool.end()
  }
}

export async function prepareMove({ session, env, sectionId }) {
  const context = { env, sectionId }
  const plan = await readFullPlan(session, {
    sectionId,
    from: env.MESPA_PERF_FROM,
    to: env.MESPA_PERF_TO,
    expectedSegments: Number(env.MESPA_PERF_EXPECTED_SEGMENTS),
  })
  const moveKey = `${sectionId}:${Number(env.MESPA_PERF_SESSION_INDEX ?? 0)}`
  let state = moveStates.get(moveKey)
  if (!state) {
    state = await verifiedAlternative(plan, context)
    moveStates.set(moveKey, state)
  }
  const segments = plan.segments.filter(segment => segment.operationId === state.operationId)
  if (segments.length !== 1) throw new Error('opération de déplacement absente ou découpée dans le plan courant')
  const current = segments[0]
  let startAt
  if (current.startAt === state.originalStart) startAt = state.alternativeStart
  else if (current.startAt === state.alternativeStart) startAt = state.originalStart
  else throw new Error('la position courante de l’opération ne correspond plus au scénario alterné')
  return {
    operationId: state.operationId,
    startAt,
    expectedVersion: plan.version,
    lock: false,
    reason: 'Mesure PERF-02 alternée sur données synthétiques',
    idempotencyKey: crypto.randomUUID(),
  }
}

export async function prepareCalculation({ env, sectionId }) {
  return {
    sectionId,
    profileId: env.MESPA_PERF_PROFILE_ID,
    horizonSeconds: Number(env.MESPA_PERF_HORIZON_SECONDS),
    expectedOperations: Number(env.MESPA_PERF_EXPECTED_OPERATIONS),
    hypotheses: [],
  }
}
