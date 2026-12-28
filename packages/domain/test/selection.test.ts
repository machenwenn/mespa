// MES-013 : recomposition du plan pour une sélection d'OF entiers (SEL-01).
// Fonctions pures, données explicites, secondes relatives à une origine stable.

import { describe, expect, it } from 'vitest'

import type { PlanOperation, PlanSegment } from '../src/plan.js'
import {
  recomposerPlanSelection,
  type ContextePlanification,
} from '../src/planning.js'

const H = 3600

function op(partial: Partial<PlanOperation> & { id: string }): PlanOperation {
  return {
    orderId: 'OF-1', durationSeconds: H, interruptible: false, minDelaySeconds: 0,
    slotIds: ['S1'], setupSeconds: 0, workforce: [], started: false,
    urgent: false, createdSeconds: 0, ...partial,
  }
}

function contexte(partial: Partial<ContextePlanification>): ContextePlanification {
  return {
    origineUtcMs: 0,
    horizonSeconds: 200 * H,
    operations: [],
    slots: [{ id: 'S1', windows: [{ start: 0, end: 200 * H }] }],
    workforcePools: [],
    zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
    nowSeconds: 0,
    ...partial,
  }
}

const seg = (operationId: string, start: number, end: number, slotId = 'S1'): PlanSegment => ({ operationId, slotId, start, end })

describe('SEL-01 · recomposition pour une sélection d’OF entiers', () => {
  it('remplace les segments des OF sélectionnés et conserve ceux des OF écartés', () => {
    const opA = op({ id: 'opA', orderId: 'OF-A' })
    const opB = op({ id: 'opB', orderId: 'OF-B' })
    const opC = op({ id: 'opC', orderId: 'OF-C' })
    const ctx = contexte({ operations: [opA, opB, opC] })

    const actifs = [
      seg('opA', 10 * H, 11 * H),
      seg('opB', 20 * H, 21 * H),
      seg('opC', 30 * H, 31 * H),
    ]
    // La simulation propose de déplacer opA et opB ; opC n'est pas sélectionnée.
    const proposes = [
      seg('opA', 50 * H, 51 * H),
      seg('opB', 60 * H, 61 * H),
      seg('opC', 99 * H, 100 * H), // proposition ignorée : OF-C non sélectionné
    ]

    const r = recomposerPlanSelection(ctx, actifs, proposes, ['OF-A', 'OF-B'])
    expect(r.ok).toBe(true)
    expect(r.exclusions).toHaveLength(0)

    // opA et opB ont leurs nouveaux segments ; opC conserve les siens.
    expect(r.segments.find(s => s.operationId === 'opA')?.start).toBe(50 * H)
    expect(r.segments.find(s => s.operationId === 'opB')?.start).toBe(60 * H)
    expect(r.segments.find(s => s.operationId === 'opC')?.start).toBe(30 * H)
    expect(r.segments).toHaveLength(3)

    // Deux modifications comptabilisées (opA et opB), pas opC.
    expect(r.modifications).toHaveLength(2)
    expect(r.modifications.map(m => m.operationId).sort()).toEqual(['opA', 'opB'])
  })

  it('B suppose que A libère son créneau : B seul échoue, A et B ensemble réussissent', () => {
    // Cas SEL-01 : opB doit prendre le créneau de opA (10h-11h sur S1).
    // Si opA n'est pas sélectionnée, elle occupe toujours 10h-11h → collision.
    const opA = op({ id: 'opA', orderId: 'OF-A' })
    const opB = op({ id: 'opB', orderId: 'OF-B' })
    const ctx = contexte({ operations: [opA, opB] })
    const actifs = [seg('opA', 10 * H, 11 * H)]
    // La simulation propose opB sur le créneau de opA (10h-11h) et opA ailleurs (50h).
    const proposes = [
      seg('opA', 50 * H, 51 * H),
      seg('opB', 10 * H, 11 * H),
    ]

    // B seul : opA conserve 10h-11h, opB proposé à 10h-11h → collision RESOURCE_CAPACITY.
    const rSeul = recomposerPlanSelection(ctx, actifs, proposes, ['OF-B'])
    expect(rSeul.ok).toBe(false)
    expect(rSeul.violations.some(v => v.code === 'RESOURCE_CAPACITY')).toBe(true)

    // A et B ensemble : opA passe à 50h, opB prend 10h → plus de collision.
    const rEnsemble = recomposerPlanSelection(ctx, actifs, proposes, ['OF-A', 'OF-B'])
    expect(rEnsemble.ok).toBe(true)
    expect(rEnsemble.segments.find(s => s.operationId === 'opA')?.start).toBe(50 * H)
    expect(rEnsemble.segments.find(s => s.operationId === 'opB')?.start).toBe(10 * H)
  })

  it('exclut un OF inconnu du périmètre avec une raison exploitable', () => {
    const opA = op({ id: 'opA', orderId: 'OF-A' })
    const ctx = contexte({ operations: [opA] })
    const actifs = [seg('opA', 10 * H, 11 * H)]

    const r = recomposerPlanSelection(ctx, actifs, [], ['OF-INCONNU'])
    expect(r.exclusions).toHaveLength(1)
    expect(r.exclusions[0]!.workOrderId).toBe('OF-INCONNU')
    expect(r.exclusions[0]!.reason).toContain('inconnu')
  })

  it('signale une opération sélectionnée sans segment proposé', () => {
    const opA = op({ id: 'opA', orderId: 'OF-A' })
    const ctx = contexte({ operations: [opA] })
    const actifs = [seg('opA', 10 * H, 11 * H)]

    // Sélection de OF-A mais aucune proposition pour opA.
    const r = recomposerPlanSelection(ctx, actifs, [], ['OF-A'])
    expect(r.exclusions.some(e => e.workOrderId === 'OF-A' && e.reason.includes('non placée'))).toBe(true)
  })

  it('revalide les précédences sur le plan recomposé', () => {
    const opA = op({ id: 'opA', orderId: 'OF-A' })
    const opB = op({ id: 'opB', orderId: 'OF-B', predecessorId: 'opA', minDelaySeconds: H })
    const ctx = contexte({ operations: [opA, opB] })

    const actifs = [
      seg('opA', 10 * H, 11 * H),
      seg('opB', 12 * H, 13 * H),
    ]
    // Proposition invalide : opB commence avant la fin de opA + délai.
    const proposes = [
      seg('opA', 50 * H, 51 * H),
      seg('opB', 50 * H + 1, 51 * H + 1), // trop tôt : 50h+1 < 51h + 1h
    ]

    const r = recomposerPlanSelection(ctx, actifs, proposes, ['OF-A', 'OF-B'])
    expect(r.ok).toBe(false)
    expect(r.violations.some(v => v.code === 'PREDECESSOR_NOT_SCHEDULABLE')).toBe(true)
  })

  it('conserve les segments hors horizon des OF écartés tout en signalant la violation préexistante', () => {
    const opA = op({ id: 'opA', orderId: 'OF-A' })
    const opC = op({ id: 'opC', orderId: 'OF-C' })
    const ctx = contexte({
      horizonSeconds: 2 * H,
      operations: [opA, opC],
      slots: [{ id: 'S1', windows: [{ start: 0, end: 2 * H }] }],
    })
    const horsHorizon = seg('opC', 3 * H, 4 * H)
    const r = recomposerPlanSelection(
      ctx,
      [seg('opA', 0, H), horsHorizon],
      [seg('opA', H, 2 * H)],
      ['OF-A'],
    )
    expect(r.ok).toBe(false)
    expect(r.violations.some(violation => violation.code === 'OUTSIDE_HORIZON' && violation.operationId === 'opC')).toBe(true)
    expect(r.segments).toContainEqual(horsHorizon)
    expect(r.segments.filter(segment => segment.operationId === 'opC')).toEqual([horsHorizon])
  })
})
