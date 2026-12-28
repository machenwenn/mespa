// Photographie d'entrée valide utilisée par les tests du contrat.

import type { SimulationInput } from '../src/index.js'

export function exempleSimulationInput(): SimulationInput {
  return {
    schemaVersion: 1,
    inputId: '11111111-1111-4111-8111-111111111111',
    correlationId: '22222222-2222-4222-8222-222222222222',
    referenceDate: '2027-01-11T08:00:00+01:00',
    timezone: 'Europe/Paris',
    horizonSeconds: 7200,
    sections: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        code: 'ATELIER-1',
        profileId: '44444444-4444-4444-8444-444444444444',
        profileVersion: 1,
        priorities: [
          { rank: 1, code: 'started', weight: 0 },
          { rank: 2, code: 'locked', weight: 0 },
          { rank: 3, code: 'urgency', weight: 10 },
          { rank: 4, code: 'latenessRisk', weight: 5 },
          { rank: 5, code: 'dueDate', weight: 2 },
          { rank: 6, code: 'seniority', weight: 1 },
        ],
      },
    ],
    workOrders: [
      {
        id: '55555555-5555-4555-8555-555555555555',
        sectionId: '33333333-3333-4333-8333-333333333333',
        externalRef: { source: 'ERP-FICTIF', number: 'OF-2027-0001', observedAt: '2027-01-10T15:00:00+01:00' },
        state: 'RELEASED',
        quantity: 20,
        unit: 'piece',
        dueDate: '2027-01-11T10:00:00+01:00',
        createdAt: '2027-01-10T15:00:00+01:00',
      },
    ],
    operations: [
      {
        id: '66666666-6666-4666-8666-666666666666',
        orderId: '55555555-5555-4555-8555-555555555555',
        label: 'Usinage',
        phaseDurations: { setup: 1800, startup: 0, run: 3600 },
        quantityReference: 10,
        quantityReferenceUnit: 'piece',
        rawTimeSeconds: 3600,
        efficiencyRatio: 1,
        interruptible: true,
        earliestStart: '2027-01-11T08:00:00+01:00',
        eligibleSlotIds: ['77777777-7777-4777-8777-777777777777'],
        workforceNeeds: [{ poolId: '88888888-8888-4888-8888-888888888888', setup: 1, startup: 0, run: 0 }],
        started: false,
        predecessors: [],
        minDelaySeconds: 0,
      },
    ],
    resources: [
      {
        id: '99999999-9999-4999-8999-999999999999',
        sectionId: '33333333-3333-4333-8333-333333333333',
        code: 'M-01',
        slots: [{ id: '77777777-7777-4777-8777-777777777777', label: 'broche' }],
      },
    ],
    calendars: [
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        siteId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        label: 'Calendrier atelier',
        assignments: [
          {
            id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            calendarId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            resourceId: '99999999-9999-4999-8999-999999999999',
            cycleId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            from: '2027-01-11T00:00:00+01:00',
            to: '2027-01-18T00:00:00+01:00',
          },
        ],
        cycles: [
          {
            id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            label: 'Semaine standard',
            shifts: [{ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', daysOfWeek: [1, 2, 3, 4, 5], startLocal: '08:00', endLocal: '17:00' }],
          },
        ],
        exceptions: [
          {
            id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            kind: 'closure',
            startAt: '2027-01-11T12:00:00+01:00',
            endAt: '2027-01-11T13:00:00+01:00',
            label: 'Pause déjeuner',
          },
        ],
      },
    ],
    workforcePools: [
      {
        id: '88888888-8888-4888-8888-888888888888',
        sectionId: '33333333-3333-4333-8333-333333333333',
        code: 'EQUIPE-A',
        windows: [{ from: '2027-01-11T08:00:00+01:00', to: '2027-01-11T17:00:00+01:00', headcount: 2 }],
      },
    ],
    locks: [],
    planVersions: [],
    parameters: {
      seed: 42,
      threads: 1,
      timeBudgetSeconds: 60,
      objective: { levels: [{ name: 'weightedTardiness', weight: 1 }] },
      hypotheses: [],
    },
    engine: { solver: 'cpsat', model: '0.1.0', profile: 'pilote-1', chargeRule: 'CHG-02-rationnel-v1' },
  }
}
