import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_OBJECTIVE_LEVELS, DEFAULT_PRIORITY_CRITERIA } from '../packages/contracts/dist/index.js'
import { construireCasSolveur } from '../apps/worker/dist/simulation.js'
import { resoudre } from '../solver/adapter/dist/index.js'

const REF = '2027-01-11T08:00:00Z'
const SECTION = '33333333-3333-4333-8333-333333333333'
const SLOT = '44444444-4444-4444-8444-444444444444'
const RESOURCE = '99999999-9999-4999-8999-999999999999'
const AUTHOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OF_URGENT = '11111111-1111-4111-8111-111111111111'
const OF_OLDER = '22222222-2222-4222-8222-222222222222'
const OP_URGENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const OP_OLDER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const iso = seconds => new Date(Date.parse(REF) + seconds * 1000).toISOString()
const priorities = () => DEFAULT_PRIORITY_CRITERIA.map(criterion => ({ ...criterion }))
const objectives = () => DEFAULT_OBJECTIVE_LEVELS.map(level => ({ ...level }))

function order(id, createdAt, options = {}) {
  return {
    id,
    sectionId: SECTION,
    state: 'RELEASED',
    quantity: 1,
    unit: 'piece',
    createdAt,
    selected: true,
    snapshotId: id,
    routingId: id,
    routingVersion: 1,
    releasedAt: createdAt,
    ...options,
  }
}

function operation(id, orderId, duration, options = {}) {
  return {
    id,
    orderId,
    label: `Opération ${id}`,
    phaseDurations: { setup: 0, startup: 0, run: duration },
    quantityReference: 1,
    quantityReferenceUnit: 'piece',
    rawTimeSeconds: duration,
    efficiencyRatio: 1,
    derivedRunSeconds: duration,
    interruptible: false,
    earliestStart: REF,
    eligibleSlotIds: [SLOT],
    workforceNeeds: [],
    started: false,
    predecessors: [],
    minDelaySeconds: 0,
    ...options,
  }
}

function input({ workOrders, operations, horizon, profileVersion = 1, criteria = priorities(), zones = { frozenUntilSeconds: 0, limitedUntilSeconds: 1 }, activeSegments = [], locks = [], windows }) {
  return {
    schemaVersion: 1,
    snapshotVersion: 2,
    inputId: '55555555-5555-4555-8555-555555555555',
    correlationId: '66666666-6666-4666-8666-666666666666',
    referenceDate: REF,
    timezone: 'UTC',
    horizonSeconds: horizon,
    sourceRevision: { planVersion: 0, planVersionId: null },
    selection: workOrders.map(item => item.id).sort(),
    activeSegments,
    externalCommitments: [],
    externalBounds: [],
    setupRules: [],
    diagnostics: [],
    scenarioDiff: { baseBusinessFingerprint: '0'.repeat(64), changes: [] },
    sections: [{
      id: SECTION,
      code: 'MICRO-PRI-02',
      profileId: SECTION,
      profileVersion,
      priorities: criteria,
      zones,
    }],
    workOrders,
    operations,
    resources: [{
      id: RESOURCE,
      sectionId: SECTION,
      code: 'M-PRI-02',
      slots: [{
        id: SLOT,
        label: 'Slot unique PRI-02',
        initialSetupKey: null,
        windows: windows ?? [{ from: REF, to: iso(horizon) }],
      }],
    }],
    calendars: [],
    workforcePools: [],
    locks,
    planVersions: [],
    parameters: {
      seed: 42,
      threads: 1,
      timeBudgetSeconds: 10,
      deterministicTimeBudget: 1,
      objective: { levels: objectives() },
      hypotheses: [],
    },
    engine: { solver: 'ortools-cpsat', model: 'mespa-industrial-v1', profile: 'micro-pri-02', chargeRule: 'CHG-02-rationnel-v1' },
  }
}

function twoOrders(criteria, profileVersion, expired = false) {
  return input({
    workOrders: [
      order(OF_URGENT, REF, {
        dueDate: iso(3600),
        urgency: {
          declared: true,
          motive: 'Urgence fictive PRI-02',
          authorId: AUTHOR,
          validUntil: iso(expired ? -1 : 3600),
          weight: 1,
        },
      }),
      order(OF_OLDER, iso(-86_400), { dueDate: iso(3600) }),
    ],
    operations: [
      operation(OP_URGENT, OF_URGENT, 3600, { deadline: iso(3600) }),
      operation(OP_OLDER, OF_OLDER, 3600, { deadline: iso(3600) }),
    ],
    horizon: 3600,
    profileVersion,
    criteria,
  })
}

async function solve(input) {
  const cas = construireCasSolveur(input)
  const output = await resoudre(cas, { budgetSeconds: 10, threads: 1, seed: 42 })
  assert.equal(output.ok, true, output.ok ? undefined : output.detail)
  if (!output.ok) throw new Error(output.detail)
  assert.equal(output.resultat.verified, true)
  return { cas, result: output.resultat }
}

function placed(result) {
  return Object.fromEntries(result.operationStates.map(state => [state.operationId, state.placed]))
}

function métier(result) {
  return {
    status: result.status,
    segments: result.segments,
    operationStates: result.operationStates,
    objective: result.objective,
    indicators: result.indicators,
  }
}

test('PRI-02 · deux profils inversent le gagnant sans modifier le brouillon initial', async () => {
  const initialInput = twoOrders(priorities(), 1)
  const avant = JSON.stringify(initialInput)
  const initial = await solve(initialInput)
  assert.deepEqual(placed(initial.result), { [OP_URGENT]: true, [OP_OLDER]: false })
  assert.ok(initial.result.orderExplanations.every(order => order.profileVersion === 1))
  assert.equal(initial.result.orderExplanations.find(order => order.id === OF_URGENT).startingRank, 1)
  assert.equal(initial.result.orderExplanations.find(order => order.id === OF_URGENT).optimizedRank, 1)
  assert.deepEqual(initial.result.objective.filter(level => level.name === 'incompleteOrders').map(level => level.value), [0, 1])

  const inverted = priorities().map(criterion => {
    if (criterion.code === 'urgency') return { ...criterion, rank: 6, weight: 1 }
    if (criterion.code === 'seniority') return { ...criterion, rank: 3, weight: 10 }
    return criterion
  })
  const second = await solve(twoOrders(inverted, 2))
  assert.deepEqual(placed(second.result), { [OP_URGENT]: false, [OP_OLDER]: true })
  assert.ok(second.result.orderExplanations.every(order => order.profileVersion === 2))
  assert.equal(second.result.orderExplanations.find(order => order.id === OF_OLDER).startingRank, 1)
  assert.equal(second.result.orderExplanations.find(order => order.id === OF_OLDER).optimizedRank, 1)
  assert.deepEqual(second.result.objective.filter(level => level.name === 'incompleteOrders').map(level => level.value), [0, 1])
  assert.equal(JSON.stringify(initialInput), avant)

  const replay = await solve(initialInput)
  assert.deepEqual(métier(replay.result), métier(initial.result))
  console.log(JSON.stringify({
    arbitrage: [initial.result, second.result].map(result => ({
      profile: result.orderExplanations.map(order => ({
        id: order.id,
        version: order.profileVersion,
        score: order.score,
        startingRank: order.startingRank,
        optimizedRank: order.optimizedRank,
        placed: order.placed,
        referenceGapSeconds: order.referenceGapSeconds,
      })),
      objective: result.objective,
      indicators: result.indicators,
    })),
  }, null, 2))
})

test('PRI-02 · une urgence expirée ne domine plus le classement', async () => {
  const { result } = await solve(twoOrders(priorities(), 1, true))
  assert.deepEqual(placed(result), { [OP_URGENT]: false, [OP_OLDER]: true })
  assert.deepEqual(result.orderExplanations.find(order => order.id === OF_URGENT).urgency, {
    declared: true,
    active: false,
    expired: true,
    weight: 1,
  })
})

test('PRI-02 · les bornes 24/72 h et 12/48 h conservent les références et bloquent le gel', async () => {
  for (const [zones, cases] of [
    [{ frozenUntilSeconds: 86_400, limitedUntilSeconds: 259_200 }, [
      [86_399, 89_999, 'gelee', true],
      [86_400, 90_000, 'limitee', false],
      [259_199, 262_799, 'limitee', false],
      [259_200, 262_800, 'libre', false],
      [86_300, 90_000, 'gelee', true],
    ]],
    [{ frozenUntilSeconds: 43_200, limitedUntilSeconds: 172_800 }, [
      [43_199, 46_799, 'gelee', true],
      [43_200, 46_800, 'limitee', false],
      [172_799, 176_399, 'limitee', false],
      [172_800, 176_400, 'libre', false],
    ]],
  ]) {
    for (const [start, end, zone, fixed] of cases) {
      const duration = end - start
      const segment = {
        operationId: OP_URGENT,
        orderId: OF_URGENT,
        sectionId: SECTION,
        slotId: SLOT,
        startAt: iso(start),
        endAt: iso(end),
        phases: { setup: 0, startup: 0, run: duration, unallocated: 0 },
      }
      const entity = input({
        workOrders: [order(OF_URGENT, REF)],
        operations: [operation(OP_URGENT, OF_URGENT, duration)],
        horizon: 400_000,
        zones,
        activeSegments: [segment],
      })
      const { cas, result } = await solve(entity)
      assert.equal(cas.operations[0].fixedRequired, fixed)
      assert.equal(result.operationStates[0].firstStart, start)
      assert.equal(result.operationStates[0].realEnd, end)
      assert.equal(result.segments[0].fixed, fixed)
      assert.equal(result.stability[0].zone, zone)
    }
  }

  const nouvelle = await solve(input({
    workOrders: [order(OF_URGENT, REF)],
    operations: [operation(OP_URGENT, OF_URGENT, 3600)],
    horizon: 100_000,
    zones: { frozenUntilSeconds: 86_400, limitedUntilSeconds: 259_200 },
  }))
  assert.equal(nouvelle.result.operationStates[0].firstStart, 86_400)
})

test('PRI-02 · urgence, encours, verrou et maintenance', async () => {
  for (const kind of ['started', 'lock']) {
    const protectedOperation = operation(OP_OLDER, OF_OLDER, 3600, {
      started: kind === 'started',
      ...(kind === 'started' ? {
        remainingSeconds: 3600,
        remainingValidatedAt: REF,
        progress: { validatedRemainingSeconds: 3600, validatedAt: REF, occupied: true, occupancyCertain: true },
      } : {}),
    })
    const active = {
      operationId: OP_OLDER,
      orderId: OF_OLDER,
      sectionId: SECTION,
      slotId: SLOT,
      startAt: REF,
      endAt: iso(3600),
      phases: { setup: 0, startup: 0, run: 3600, unallocated: 0 },
    }
    const locks = kind === 'lock' ? [{
      id: '12121212-1212-4121-8121-121212121212',
      operationId: OP_OLDER,
      slotId: SLOT,
      startAt: REF,
      endAt: iso(3600),
      reason: 'Verrou fictif PRI-02',
      authorId: AUTHOR,
      createdAt: REF,
      planVersion: 1,
    }] : []
    const entity = input({
      workOrders: [
        order(OF_OLDER, iso(-86_400)),
        order(OF_URGENT, REF, {
          dueDate: REF,
          urgency: { declared: true, motive: 'Urgence fictive', authorId: AUTHOR, validUntil: iso(7200), weight: 100 },
        }),
      ],
      operations: [protectedOperation, operation(OP_URGENT, OF_URGENT, 3600, { deadline: REF })],
      horizon: 7200,
      activeSegments: [active],
      locks,
    })
    const { result } = await solve(entity)
    const states = Object.fromEntries(result.operationStates.map(state => [state.operationId, state]))
    assert.equal(states[OP_OLDER].firstStart, 0)
    assert.equal(states[OP_URGENT].firstStart, 3600)

    const maintenance = structuredClone(entity)
    maintenance.resources[0].slots[0].windows = [{ from: iso(3600), to: iso(7200) }]
    const conflict = await solve(maintenance)
    const conflictState = conflict.result.operationStates.find(state => state.operationId === OP_OLDER)
    assert.equal(conflictState.placed, false)
    assert.ok(conflict.result.unplaced.find(item => item.operationId === OP_OLDER).reasons.some(reason => reason.code === 'LOCK_CONFLICT'))
    assert.ok(conflict.result.reservations.some(segment => segment.operationId === OP_OLDER && segment.start === 0 && segment.end === 3600))
    assert.equal(conflict.result.complete, false)
  }
})
