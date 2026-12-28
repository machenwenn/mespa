import { describe, expect, it } from 'vitest'

import type { PlanInput, PlanOperation, PlanSegment } from '../src/plan.js'
import { evaluerPrioritesOrders, type OrderPriorityData, type ProfileCriterion } from '../src/priorites.js'
import { verifierPlan } from '../src/verificateur.js'
import { translationStricte, zoneDeplacement, zoneTouchee, ZONES_INITIALES } from '../src/zones.js'

const CRITERIA: ProfileCriterion[] = [
  { rank: 1, code: 'started', weight: 0, enabled: true },
  { rank: 2, code: 'locked', weight: 0, enabled: true },
  { rank: 3, code: 'urgency', weight: 10, enabled: true },
  { rank: 4, code: 'latenessRisk', weight: 5, enabled: true },
  { rank: 5, code: 'dueDate', weight: 2, enabled: true },
  { rank: 6, code: 'seniority', weight: 1, enabled: true },
]

function order(id: string, createdSeconds: number, urgent: boolean): OrderPriorityData {
  return {
    id,
    started: false,
    locked: false,
    createdSeconds,
    referenceSeconds: 0,
    horizonSeconds: 3600,
    dueSeconds: 3600,
    earliestFinishSeconds: 3600,
    urgency: urgent ? { declared: true, validUntilSeconds: 3600, weight: 1 } : { declared: false },
  }
}

function operation(reference: PlanSegment, started = false): PlanOperation {
  return {
    id: reference.operationId,
    orderId: 'OF-1',
    durationSeconds: reference.end - reference.start,
    interruptible: false,
    minDelaySeconds: 0,
    slotIds: [reference.slotId],
    setupSeconds: 0,
    phaseDurations: { setup: 0, startup: 0, run: reference.end - reference.start, unallocated: 0 },
    workforce: [],
    started,
    referenceSegments: [reference],
    createdSeconds: 0,
  }
}

function input(reference: PlanSegment, started = false): PlanInput {
  return {
    horizonSeconds: 400_000,
    operations: [operation(reference, started)],
    slots: [{ id: reference.slotId, windows: [{ start: 0, end: 400_000 }] }],
    segments: [reference],
    workforcePools: [],
    zones: ZONES_INITIALES,
    nowSeconds: 0,
  }
}

describe('PRI-02 · valeurs et ordre des priorités', () => {
  it('inverse le départage urgency/seniority avec des scores indépendants', () => {
    const orders = [order('B-URGENT', 0, true), order('A-ANCIEN', -86_400, false)]
    const initial = evaluerPrioritesOrders(orders, CRITERIA)
    expect(initial.map(item => [item.orderId, item.startingRank, item.score])).toEqual([
      ['B-URGENT', 1, 5125],
      ['A-ANCIEN', 2, 1225],
    ])
    const invertedCriteria = CRITERIA.map(criterion => {
      if (criterion.code === 'urgency') return { ...criterion, rank: 6, weight: 1 }
      if (criterion.code === 'seniority') return { ...criterion, rank: 3, weight: 10 }
      return { ...criterion }
    })
    const inverted = evaluerPrioritesOrders(orders, invertedCriteria)
    expect(inverted.map(item => [item.orderId, item.startingRank, item.score])).toEqual([
      ['A-ANCIEN', 1, 5125],
      ['B-URGENT', 2, 1225],
    ])
    expect(inverted[0]?.criteria.find(criterion => criterion.code === 'seniority')).toMatchObject({
      rawValue: -86_400,
      normalizedValue: 100,
      coefficient: 40,
      contribution: 4000,
    })
  })

  it('compare une urgence à son expiration et laisse les données absentes en dernier', () => {
    const expired = order('B-EXPIRE', 0, true)
    expired.urgency = { declared: true, validUntilSeconds: -1, weight: 50 }
    const missing = order('A-SANS-DATE', -86_400, false)
    missing.dueSeconds = undefined
    missing.earliestFinishSeconds = undefined
    const result = evaluerPrioritesOrders([expired, missing], CRITERIA)
    expect(result.find(item => item.orderId === 'B-EXPIRE')?.urgency).toEqual({
      declared: true,
      active: false,
      expired: true,
      weight: 50,
    })
    expect(result.find(item => item.orderId === 'A-SANS-DATE')?.criteria.find(criterion => criterion.code === 'latenessRisk')).toMatchObject({
      rawValue: null,
      missing: true,
      active: false,
    })
    expect(result.at(-1)?.orderId).toBe('A-SANS-DATE')
  })

  it('conserve les protectionsStarted et locked même si les critères métier sont réordonnés', () => {
    const started = { ...order('C', 0, false), started: true }
    const locked = { ...order('B', 0, false), locked: true }
    const ordinary = order('A', -100_000, true)
    const result = evaluerPrioritesOrders([ordinary, locked, started], CRITERIA.map(criterion => ({ ...criterion, enabled: false })))
    expect(result.map(item => item.orderId)).toEqual(['C', 'B', 'A'])
  })
})

describe('PRI-02 · zones de stabilité', () => {
  it('classe les quatre bornes et la zone la plus restrictive', () => {
    expect(zoneTouchee(86_399, 86_400, ZONES_INITIALES)).toBe('gelee')
    expect(zoneTouchee(86_400, 86_401, ZONES_INITIALES)).toBe('limitee')
    expect(zoneTouchee(259_199, 259_200, ZONES_INITIALES)).toBe('limitee')
    expect(zoneTouchee(259_200, 259_201, ZONES_INITIALES)).toBe('libre')
    expect(zoneDeplacement([{ start: 259_200, end: 259_201 }], [{ start: 0, end: 1 }], ZONES_INITIALES)).toBe('gelee')
    expect(zoneDeplacement([{ start: 86_400, end: 86_401 }], [{ start: 259_200, end: 259_201 }], ZONES_INITIALES)).toBe('limitee')
    expect(zoneTouchee(86_300, 90_000, ZONES_INITIALES)).toBe('gelee')
  })

  it('rejoue les mêmes bornes avec des seuils de 12 h et 48 h', () => {
    const zones = { frozenUntilSeconds: 43_200, limitedUntilSeconds: 172_800 }
    expect(zoneTouchee(43_199, 43_200, zones)).toBe('gelee')
    expect(zoneTouchee(43_200, 43_201, zones)).toBe('limitee')
    expect(zoneTouchee(172_799, 172_800, zones)).toBe('limitee')
    expect(zoneTouchee(172_800, 172_801, zones)).toBe('libre')
  })

  it('accepte une référence gelée inchangée et refuse sa modification', () => {
    const reference = { operationId: 'OP-1', slotId: 'S1', start: 86_399, end: 89_999 }
    expect(verifierPlan(input(reference)).ok).toBe(true)
    const modified = { ...reference, start: 86_000, end: 89_600 }
    const violations = verifierPlan({ ...input(reference), segments: [modified] }).violations
    expect(violations.map(violation => violation.code)).toContain('FROZEN_WINDOW')
  })

  it('protège un encours passé qui déborde et refuse sa translation', () => {
    const reference = { operationId: 'OP-1', slotId: 'S1', start: -10, end: 3600 }
    const current = input(reference, true)
    expect(verifierPlan(current).ok).toBe(true)
    const result = translationStricte([reference], 3600, current)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.violations.map(violation => violation.code)).toContain('LOCK_CONFLICT')
  })
})
