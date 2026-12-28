import { describe, expect, it } from 'vitest'

import type { SimulationInput } from '@mespa/contracts'

import { assurerResultatSimulationEngageable, segmentsDeResultatIndustriel } from '../src/photographie.js'

const OPERATION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORDER = '11111111-1111-4111-8111-111111111111'
const SLOT = '44444444-4444-4444-8444-444444444444'
const RESOURCE = '99999999-9999-4999-8999-999999999999'

const input = {
  referenceDate: '2027-01-11T08:00:00Z',
  horizonSeconds: 21_600,
  operations: [{ id: OPERATION, orderId: ORDER, eligibleSlotIds: [SLOT] }],
  workOrders: [{ id: ORDER, selected: true }],
  resources: [{ id: RESOURCE, slots: [{ id: SLOT }] }],
} as SimulationInput

function resultat() {
  return {
    format: 'mespa-industrial-v1',
    verified: true,
    complete: true,
    engageable: true,
    status: 'OPTIMAL',
    unsupportedConstraints: [],
    operationStates: [{
      operationId: OPERATION,
      placed: true,
      slotId: SLOT,
      firstStart: 0,
      realEnd: 14_400,
      durationSeconds: 10_800,
    }],
    unplaced: [],
    segments: [
      { index: 0, operationId: OPERATION, slotId: SLOT, resourceId: RESOURCE, start: 0, end: 7_200, phases: { setup: 0, startup: 0, run: 7_200, unallocated: 0 }, fixed: false },
      { index: 1, operationId: OPERATION, slotId: SLOT, resourceId: RESOURCE, start: 10_800, end: 14_400, phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 }, fixed: false },
    ],
  }
}

describe('OPT-04 · consommation du résultat industriel', () => {
  it('convertit les segments multiples sans perdre les UUID ni les bornes', () => {
    const segments = segmentsDeResultatIndustriel(input, resultat())
    expect(segments).toEqual([
      {
        operationId: OPERATION,
        slotId: SLOT,
        startAt: new Date('2027-01-11T08:00:00Z'),
        endAt: new Date('2027-01-11T10:00:00Z'),
        phases: { setup: 0, startup: 0, run: 7_200, unallocated: 0 },
      },
      {
        operationId: OPERATION,
        slotId: SLOT,
        startAt: new Date('2027-01-11T11:00:00Z'),
        endAt: new Date('2027-01-11T12:00:00Z'),
        phases: { setup: 0, startup: 0, run: 3_600, unallocated: 0 },
      },
    ])
  })

  it('interdit un résultat incomplet même si des segments sont présents', () => {
    const payload = { ...resultat(), complete: false, engageable: false, unsupportedConstraints: ['workforce-phases'] }
    expect(() => assurerResultatSimulationEngageable(payload)).toThrowError(expect.objectContaining({ code: 'CONFLICT' }))
    expect(() => segmentsDeResultatIndustriel(input, payload)).toThrowError(expect.objectContaining({ code: 'CONFLICT' }))
  })

  it('interdit le vieux format simplifié sur le chemin industrielle', () => {
    expect(() => assurerResultatSimulationEngageable({ verified: true, assignments: [] })).toThrowError(expect.objectContaining({ code: 'CONFLICT' }))
  })
})
