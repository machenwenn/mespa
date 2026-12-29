import { describe, expect, it } from 'vitest'

import type { SimulationView } from '@mespa/contracts'

import { applicationAccess, formatScenarioDelta } from '../components/scenario-utils'

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const NOW = '2027-01-11T08:00:00.000Z'

function scenario(overrides: Partial<SimulationView> = {}): SimulationView {
  return {
    schemaVersion: 1,
    simulationId: ID,
    sectionId: OTHER_ID,
    cycle: 'DRAFT',
    label: 'Variante test',
    parentSimulationId: null,
    authorId: ID,
    createdAt: NOW,
    updatedAt: NOW,
    job: {
      schemaVersion: 1,
      jobId: OTHER_ID,
      simulationId: ID,
      sectionId: OTHER_ID,
      state: 'SUCCEEDED',
      progress: null,
      attempt: 1,
      createdAt: NOW,
      updatedAt: NOW,
      finishedAt: NOW,
      elapsedSeconds: 1,
      budgetSeconds: 5,
      lastError: null,
      correlationId: ID,
    },
    solverStatus: 'OPTIMAL',
    verificationDecision: 'ACCEPTED',
    referenceDate: NOW,
    horizonSeconds: 3600,
    selection: [ID],
    profileId: ID,
    profileVersion: 1,
    planVersion: 1,
    planVersionId: OTHER_ID,
    correlationId: ID,
    input: null,
    inputError: null,
    resultat: {
      solverStatus: 'OPTIMAL',
      payload: {},
      verification: {
        schemaVersion: 1,
        controllerVersion: 'VER-02-1.0.0',
        decision: 'ACCEPTED',
        physicalValid: true,
        complete: true,
        solverStatus: 'OPTIMAL',
        optimalityDeclared: true,
        optimalityCertified: false,
        engagementCandidate: true,
        checkedAt: NOW,
        inputFingerprint: 'a'.repeat(64),
        resultFingerprint: 'b'.repeat(64),
        correlationId: ID,
        violations: [],
      },
      createdAt: NOW,
    },
    permissions: ['aps.apply'],
    ...overrides,
  }
}

function access(value: SimulationView, overrides: Partial<Parameters<typeof applicationAccess>[0]> = {}) {
  return applicationAccess({
    scenario: value,
    permissions: value.permissions,
    currentVersion: 1,
    previewExpectedVersion: 1,
    confirmed: true,
    ...overrides,
  })
}

describe('CMP-02 · actions autorisées selon les preuves', () => {
  it('autorise OPTIMAL et FEASIBLE seulement avec une preuve candidate et les préconditions', () => {
    expect(access(scenario()).allowed).toBe(true)
    const feasible = scenario({ solverStatus: 'FEASIBLE' })
    feasible.resultat!.solverStatus = 'FEASIBLE'
    feasible.resultat!.verification!.solverStatus = 'FEASIBLE'
    feasible.resultat!.verification!.optimalityDeclared = false
    expect(access(feasible).allowed).toBe(true)
    expect(access(scenario({ solverStatus: 'UNKNOWN' }))).toEqual({ allowed: false, reason: 'SOLVER' })
    expect(access(scenario({ solverStatus: 'INFEASIBLE' }))).toEqual({ allowed: false, reason: 'SOLVER' })
  })

  it('distingue preuve refusée, cycle, job, droit, prévisualisation, référence et confirmation', () => {
    const refused = scenario()
    refused.resultat!.verification!.decision = 'REJECTED'
    refused.resultat!.verification!.engagementCandidate = false
    expect(access(refused)).toEqual({ allowed: false, reason: 'VERIFICATION' })
    expect(access(scenario({ cycle: 'STALE' }))).toEqual({ allowed: false, reason: 'CYCLE' })
    const running = scenario()
    running.job.state = 'RUNNING'
    expect(access(running)).toEqual({ allowed: false, reason: 'JOB' })
    expect(access(scenario({ permissions: [] }))).toEqual({ allowed: false, reason: 'DROIT' })
    expect(access(scenario(), { previewExpectedVersion: null })).toEqual({ allowed: false, reason: 'PREVIEW' })
    expect(access(scenario(), { currentVersion: 2 })).toEqual({ allowed: false, reason: 'REFERENCE' })
    expect(access(scenario(), { confirmed: false })).toEqual({ allowed: false, reason: 'CONFIRMATION' })
  })

  it('distingue zéro, mesure absente, unité et sens favorable', () => {
    expect(formatScenarioDelta(0)).toContain('inchangé')
    expect(formatScenarioDelta(null)).toBe('non calculable')
    expect(formatScenarioDelta(-900)).toContain('favorable')
    expect(formatScenarioDelta(900)).toContain('défavorable')
    expect(formatScenarioDelta(2, null, 'count')).toContain('à interpréter')
    expect(formatScenarioDelta(0.25, null, 'ratio')).toContain('points de %')
  })
})
