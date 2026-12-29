// MES-008 : vérificateur indépendant — HUM-01, SEQ-01 et rejets de plans erronés.

import { describe, expect, it } from 'vitest'

import type { PlanInput, PlanOperation } from '../src/plan.js'
import { verifierPlan } from '../src/verificateur.js'

const H = 3600

function op(partial: Partial<PlanOperation> & { id: string }): PlanOperation {
  return {
    orderId: 'OF-1', durationSeconds: H, interruptible: false, minDelaySeconds: 0,
    slotIds: ['S1'], setupSeconds: 0, workforce: [], started: false,
    urgent: false, createdSeconds: 0, ...partial,
  }
}

function input(partial: Partial<PlanInput>): PlanInput {
  return {
    horizonSeconds: 24 * H,
    operations: [], slots: [{ id: 'S1', windows: [{ start: 0, end: 24 * H }] }],
    segments: [], workforcePools: [], zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 }, nowSeconds: 0, ...partial,
  }
}

describe('HUM-01 · trois machines, deux personnes, trois travaux d’une heure à 6 h', () => {
  const ops = [op({ id: 't1', slotIds: ['S1'] }), op({ id: 't2', slotIds: ['S2'] }), op({ id: 't3', slotIds: ['S3'] })]
  const slots = ['S1', 'S2', 'S3'].map(id => ({ id, windows: [{ start: 0, end: 24 * H }] }))
  const pools = [{ poolId: 'equipe', start: 0, end: 24 * H, headcount: 2 }]
  const phases = { setup: 0, startup: 0, run: H, unallocated: 0 }
  const avecEffectif = ops.map(o => ({
    ...o,
    phaseDurations: phases,
    workforce: [{ poolId: 'equipe', count: 1 }],
    workforcePhases: [{ poolId: 'equipe', setup: 0, startup: 0, run: 1 }],
  }))
  const segmentHumain = (operationId: string, slotId: string, start: number) => ({
    operationId, slotId, start, end: start + H, phases,
  })

  it('deux départs à 6 h et le troisième à 7 h sont valides', () => {
    const r = verifierPlan(input({
      operations: avecEffectif, slots, workforcePools: pools,
      segments: [
        segmentHumain('t1', 'S1', 6 * H),
        segmentHumain('t2', 'S2', 6 * H),
        segmentHumain('t3', 'S3', 7 * H),
      ],
    }))
    expect(r.ok).toBe(true)
  })

  it('trois départs simultanés à 6 h violent la capacité humaine', () => {
    const r = verifierPlan(input({
      operations: avecEffectif, slots, workforcePools: pools,
      segments: [
        segmentHumain('t1', 'S1', 6 * H),
        segmentHumain('t2', 'S2', 6 * H),
        segmentHumain('t3', 'S3', 6 * H),
      ],
    }))
    expect(r.ok).toBe(false)
    expect(r.violations.some(v => v.code === 'WORKFORCE_CAPACITY')).toBe(true)
  })

  it('une donnée d’effectif absente produit WORKFORCE_UNKNOWN', () => {
    const r = verifierPlan(input({
      operations: avecEffectif, slots, workforcePools: [],
      segments: [segmentHumain('t1', 'S1', 6 * H)],
    }))
    expect(r.violations.some(v => v.code === 'WORKFORCE_UNKNOWN')).toBe(true)
  })
})

describe('SEQ-01 · précédences et rejets expliqués', () => {
  it('un délai minimal non respecté est rejeté sans date inventée', () => {
    const r = verifierPlan(input({
      operations: [op({ id: 'a' }), op({ id: 'b', predecessorId: 'a', minDelaySeconds: 2 * H })],
      segments: [
        { operationId: 'a', slotId: 'S1', start: 0, end: H },
        { operationId: 'b', slotId: 'S1', start: 2 * H, end: 3 * H }, // délai 1 h < 2 h
      ],
    }))
    expect(r.ok).toBe(false)
    expect(r.violations).toContainEqual(expect.objectContaining({ code: 'PREDECESSOR_NOT_SCHEDULABLE', operationId: 'b' }))
  })

  it('un prédécesseur non placé bloque le successeur', () => {
    const r = verifierPlan(input({
      operations: [op({ id: 'a' }), op({ id: 'b', predecessorId: 'a' })],
      segments: [{ operationId: 'b', slotId: 'S1', start: H, end: 2 * H }],
    }))
    expect(r.violations.some(v => v.code === 'PREDECESSOR_NOT_SCHEDULABLE' && v.operationId === 'b')).toBe(true)
  })

  it('une insertion qui rallonge le réglage du voisin est signalée SETUP_CONFLICT', () => {
    const r = verifierPlan(input({
      operations: [
        op({ id: 'a', setupKey: 'X', setupSeconds: 0 }),
        op({ id: 'b', setupKey: 'Y', setupSeconds: H }),
      ],
      segments: [
        { operationId: 'a', slotId: 'S1', start: 0, end: H },
        { operationId: 'b', slotId: 'S1', start: H, end: 2 * H }, // écart 0 < réglage 1 h
      ],
    }))
    expect(r.violations.some(v => v.code === 'SETUP_CONFLICT')).toBe(true)
  })

  it('accepte le réglage inclus dans les phases sans exiger un second intervalle', () => {
    const phasesA = { setup: 0, startup: 0, run: H, unallocated: 0 }
    const phasesB = { setup: H, startup: 0, run: H, unallocated: 0 }
    const result = verifierPlan(input({
      operations: [
        op({ id: 'a', durationSeconds: H, setupKey: 'X', setupSeconds: 0, phaseDurations: phasesA }),
        op({ id: 'b', durationSeconds: 2 * H, setupKey: 'Y', setupSeconds: H, phaseDurations: phasesB }),
      ],
      segments: [
        { operationId: 'a', slotId: 'S1', start: 0, end: H, phases: phasesA },
        { operationId: 'b', slotId: 'S1', start: H, end: 3 * H, phases: phasesB },
      ],
    }))
    expect(result.ok).toBe(true)
  })

  it('exige un réglage nul entre deux opérations de même famille', () => {
    const phasesA = { setup: 0, startup: 0, run: H, unallocated: 0 }
    const baseB = { setup: H, startup: 0, run: H, unallocated: 0 }
    const operations = [
      op({ id: 'a', durationSeconds: H, setupKey: 'X', setupSeconds: 0, phaseDurations: phasesA }),
      op({ id: 'b', durationSeconds: 2 * H, setupKey: 'X', setupSeconds: H, phaseDurations: baseB }),
    ]
    const valid = verifierPlan(input({
      operations,
      segments: [
        { operationId: 'a', slotId: 'S1', start: 0, end: H, phases: phasesA },
        { operationId: 'b', slotId: 'S1', start: H, end: 2 * H, phases: phasesA },
      ],
    }))
    expect(valid.ok).toBe(true)
    const invalid = verifierPlan(input({
      operations,
      segments: [
        { operationId: 'a', slotId: 'S1', start: 0, end: H, phases: phasesA },
        { operationId: 'b', slotId: 'S1', start: H, end: 3 * H, phases: baseB },
      ],
    }))
    expect(invalid.violations).toContainEqual(expect.objectContaining({ code: 'SETUP_CONFLICT', operationId: 'b' }))
  })

  it('un plan erroné est rejeté : chevauchement, hors horizon, hors calendrier, durée fausse', () => {
    const r = verifierPlan(input({
      horizonSeconds: 10 * H,
      operations: [op({ id: 'a', durationSeconds: H }), op({ id: 'b', durationSeconds: 2 * H })],
      slots: [{ id: 'S1', windows: [{ start: 0, end: 8 * H }] }, { id: 'S2', windows: [{ start: 0, end: 8 * H }] }],
      segments: [
        { operationId: 'a', slotId: 'S1', start: 0, end: H },
        { operationId: 'a', slotId: 'S1', start: 0, end: H }, // doublon même slot
        { operationId: 'b', slotId: 'S2', start: 9 * H, end: 11 * H }, // hors horizon + hors calendrier
      ],
    }))
    expect(r.ok).toBe(false)
    const codes = r.violations.map(v => v.code)
    expect(codes).toContain('RESOURCE_CAPACITY')
    expect(codes).toContain('OUTSIDE_HORIZON')
    expect(codes).toContain('CALENDAR_CAPACITY')
    expect(codes).toContain('SEGMENT_INVALIDE') // durée 2 h ≠ charge… non : b a 2 h sur 2 h ; le doublon de a porte la durée à 2 h ≠ 1 h
  })
})
