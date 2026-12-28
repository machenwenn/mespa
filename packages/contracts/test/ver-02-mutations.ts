import type { SimulationInput } from '../src/index.js'
import {
  VER02,
  syncVer02State,
  type Ver02Result,
  type Ver02Segment,
} from './ver-02-fixture.js'

export interface Ver02Mutation {
  id: string
  family: 'structure' | 'protection' | 'charge' | 'eligibility' | 'calendar' | 'workforce' | 'precedence' | 'indicators' | 'status' | 'attachment'
  codes: string[]
  prepareInput?: (input: SimulationInput) => void
  mutate: (input: SimulationInput, result: Ver02Result) => void
}

function segment(result: Ver02Result, operationId: string) {
  const found = result.segments.find(candidate => candidate.operationId === operationId)
  if (!found) throw new Error(`segment absent pour ${operationId}`)
  return found
}

function replaceSegments(result: Ver02Result, operationId: string, replacements: Ver02Segment[]): void {
  const index = result.segments.findIndex(candidate => candidate.operationId === operationId)
  if (index < 0) throw new Error(`segment absent pour ${operationId}`)
  const segments = result.segments.filter(candidate => candidate.operationId !== operationId)
  segments.splice(Math.min(index, segments.length), 0, ...replacements)
  result.segments = segments
  syncVer02State(result, operationId)
}

export const VER02_MUTATIONS: Ver02Mutation[] = [
  {
    id: 'invented-operation',
    family: 'structure',
    codes: ['UNESTIMATED_OPERATION'],
    mutate: (_input, result) => {
      segment(result, VER02.operationA).operationId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    },
  },
  {
    id: 'duplicate-segment',
    family: 'structure',
    codes: ['SEGMENT_DUPLICATE'],
    mutate: (_input, result) => {
      const duplicate = structuredClone(result.segments[0]!)
      duplicate.index = result.segments.length
      result.segments.push(duplicate)
    },
  },
  {
    id: 'self-overlap',
    family: 'structure',
    codes: ['INTERLEAVING'],
    prepareInput: input => {
      input.operations.find(candidate => candidate.id === VER02.operationA)!.interruptible = true
    },
    mutate: (_input, result) => {
      const original = segment(result, VER02.operationA)
      replaceSegments(result, VER02.operationA, [
        {
          ...original,
          end: original.start + 2_000,
          phases: { setup: 600, startup: 0, run: 1_400, unallocated: 0 },
        },
        {
          ...original,
          index: original.index + 1,
          start: original.start + 1_000,
          end: original.start + 2_600,
          phases: { setup: 0, startup: 0, run: 1_600, unallocated: 0 },
        },
      ])
    },
  },
  {
    id: 'truncated-result',
    family: 'structure',
    codes: ['RESULT_TRUNCATED'],
    mutate: (_input, result) => {
      result.operationStates = result.operationStates.filter(candidate => candidate.operationId !== VER02.operationB)
    },
  },
  {
    id: 'fractional-time',
    family: 'structure',
    codes: ['NON_INTEGER_TIME'],
    mutate: (_input, result) => {
      segment(result, VER02.operationA).start = 0.5
    },
  },
  {
    id: 'negative-duration',
    family: 'structure',
    codes: ['NEGATIVE_DURATION'],
    mutate: (_input, result) => {
      const target = segment(result, VER02.operationA)
      target.end = target.start - 1
    },
  },
  {
    id: 'outside-horizon',
    family: 'structure',
    codes: ['OUTSIDE_HORIZON'],
    mutate: (_input, result) => {
      const target = segment(result, VER02.operationA)
      target.start = 19_000
      target.end = 22_600
    },
  },
  {
    id: 'lock-removed',
    family: 'protection',
    codes: ['LOCK_CONFLICT'],
    mutate: (_input, result) => {
      result.segments = result.segments.filter(candidate => candidate.operationId !== VER02.operationLock)
      syncVer02State(result, VER02.operationLock)
      result.unplaced.push({ operationId: VER02.operationLock, reasons: [{ code: 'TIME_LIMIT', detail: 'Mutation de retrait du verrou' }] })
    },
  },
  {
    id: 'multisegment-removed',
    family: 'protection',
    codes: ['PHASE_DURATION_MISMATCH'],
    prepareInput: input => {
      input.operations.find(candidate => candidate.id === VER02.operationA)!.interruptible = true
    },
    mutate: (_input, result) => {
      const original = segment(result, VER02.operationA)
      const first = { ...original, end: 1_800, phases: { setup: 600, startup: 0, run: 1_200, unallocated: 0 } }
      const second = { ...original, index: original.index + 1, start: 1_800, phases: { setup: 0, startup: 0, run: 1_800, unallocated: 0 } }
      result.segments.splice(result.segments.indexOf(original), 1, first, second)
      result.segments = result.segments.filter(candidate => candidate !== second)
      result.segments.forEach((candidate, index) => { candidate.index = index })
      syncVer02State(result, VER02.operationA)
    },
  },
  {
    id: 'reservation-removed',
    family: 'protection',
    codes: ['RESERVATION_MISMATCH'],
    mutate: (_input, result) => {
      result.reservations = []
    },
  },
  {
    id: 'run-shortened',
    family: 'charge',
    codes: ['PHASE_DURATION_MISMATCH'],
    mutate: (_input, result) => {
      const target = segment(result, VER02.operationA)
      target.end -= 1
      target.phases!.run -= 1
      syncVer02State(result, VER02.operationA)
    },
  },
  {
    id: 'second-setup',
    family: 'charge',
    codes: ['SETUP_CONFLICT'],
    mutate: (_input, result) => {
      segment(result, VER02.operationB).phases!.setup = 600
      syncVer02State(result, VER02.operationB)
    },
  },
  {
    id: 'phase-swapped',
    family: 'charge',
    codes: ['PHASE_DURATION_MISMATCH'],
    mutate: (_input, result) => {
      const phases = segment(result, VER02.operationA).phases!
      phases.setup = 3_000
      phases.run = 600
      syncVer02State(result, VER02.operationA)
    },
  },
  {
    id: 'phase-order-reversed',
    family: 'charge',
    codes: ['SEGMENT_INVALIDE'],
    prepareInput: input => {
      input.operations.find(candidate => candidate.id === VER02.operationA)!.interruptible = true
    },
    mutate: (_input, result) => {
      const original = segment(result, VER02.operationA)
      if (original.end - original.start !== 3_600) throw new Error('le MICRO attend une opération A de 3600 s')
      replaceSegments(result, VER02.operationA, [
        {
          ...original,
          end: original.start + 1_800,
          phases: { setup: 0, startup: 0, run: 1_800, unallocated: 0 },
        },
        {
          ...original,
          index: original.index + 1,
          start: original.start + 1_800,
          end: original.end,
          phases: { setup: 600, startup: 0, run: 1_200, unallocated: 0 },
        },
      ])
    },
  },
  {
    id: 'ineligible-open-slot',
    family: 'eligibility',
    codes: ['NO_ELIGIBLE_RESOURCE'],
    mutate: (_input, result) => {
      const target = segment(result, VER02.operationA)
      target.slotId = VER02.slot2
      target.resourceId = VER02.resource2
      target.start = 14_401
      target.end = 18_001
      syncVer02State(result, VER02.operationA)
    },
  },
  {
    id: 'maintenance-crossing',
    family: 'calendar',
    codes: ['CALENDAR_CAPACITY'],
    mutate: (_input, result) => {
      const target = segment(result, VER02.operationB)
      target.start = 16_000
      target.end = 19_600
      syncVer02State(result, VER02.operationB)
    },
  },
  {
    id: 'workforce-exceeded',
    family: 'workforce',
    codes: ['WORKFORCE_CAPACITY'],
    mutate: (_input, result) => {
      const target = segment(result, VER02.operationB)
      target.start = 0
      target.end = 3_600
      syncVer02State(result, VER02.operationB)
    },
  },
  {
    id: 'second-predecessor',
    family: 'precedence',
    codes: ['PREDECESSOR_NOT_SCHEDULABLE'],
    mutate: (_input, result) => {
      const target = segment(result, VER02.operationB)
      target.start = 7_200
      target.end = 10_800
      syncVer02State(result, VER02.operationB)
    },
  },
  {
    id: 'max-delay',
    family: 'precedence',
    codes: ['PREDECESSOR_NOT_SCHEDULABLE'],
    prepareInput: input => {
      const operation = input.operations.find(candidate => candidate.id === VER02.operationB)!
      operation.predecessors.find(candidate => candidate.operationId === VER02.operationA)!.maxDelaySeconds = 4_000
    },
    mutate: (_input, result) => {
      const target = segment(result, VER02.operationB)
      target.start = 7_601
      target.end = 11_201
      syncVer02State(result, VER02.operationB)
    },
  },
  {
    id: 'frozen-moved',
    family: 'protection',
    codes: ['FROZEN_WINDOW'],
    prepareInput: input => {
      input.sections[0]!.zones = { frozenUntilSeconds: 8_000, limitedUntilSeconds: 9_000 }
    },
    mutate: (_input, result) => {
      const target = segment(result, VER02.operationB)
      target.start = 7_200
      target.end = 10_800
      syncVer02State(result, VER02.operationB)
    },
  },
  {
    id: 'lock-moved',
    family: 'protection',
    codes: ['LOCK_CONFLICT', 'STABILITY_MISMATCH'],
    mutate: (_input, result) => {
      const target = segment(result, VER02.operationLock)
      target.start += 1
      target.end += 1
      syncVer02State(result, VER02.operationLock)
    },
  },
  {
    id: 'early-makespan',
    family: 'indicators',
    codes: ['INDICATOR_MISMATCH'],
    mutate: (_input, result) => {
      result.indicators.makespan -= 1
    },
  },
  {
    id: 'profile-version',
    family: 'attachment',
    codes: ['PROFILE_MISMATCH'],
    mutate: (_input, result) => {
      const profile = result.parameters.profile as { sections: { profileVersion: number }[] }
      profile.sections[0]!.profileVersion = 8
    },
  },
  {
    id: 'unsupported-constraint',
    family: 'status',
    codes: ['UNSUPPORTED_CONSTRAINT'],
    mutate: (_input, result) => {
      result.unsupportedConstraints = ['remaining-phase-allocation']
    },
  },
  {
    id: 'solver-proof-missing',
    family: 'status',
    codes: ['PROOF_MISMATCH'],
    mutate: (_input, result) => {
      result.verified = false
    },
  },
  {
    id: 'unknown-success',
    family: 'status',
    codes: ['SOLVER_STATUS_UNKNOWN'],
    mutate: (_input, result) => {
      result.status = 'UNKNOWN'
      result.verified = true
    },
  },
]
