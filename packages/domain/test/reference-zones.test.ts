// MES-008 : référence déterministe (HUM-01), priorités (PRI-01) et zones (HOR-01, GNT-01).

import { describe, expect, it } from 'vitest'

import type { PlanInput, PlanOperation } from '../src/plan.js'
import { construireReference } from '../src/reference.js'
import { comparerPriorite, explicationDepartage, ORDRE_INITIAL, type ContextePriorite } from '../src/priorites.js'
import { translationStricte, zoneTouchee, ZONES_INITIALES } from '../src/zones.js'

const H = 3600

function op(partial: Partial<PlanOperation> & { id: string }): PlanOperation {
  return {
    orderId: 'OF-1', durationSeconds: H, interruptible: false, minDelaySeconds: 0,
    slotIds: ['S1'], setupSeconds: 0, workforce: [], started: false,
    urgent: false, createdSeconds: 0, ...partial,
  }
}

function base(partial: Partial<PlanInput>): Omit<PlanInput, 'segments'> {
  return {
    horizonSeconds: 24 * H,
    operations: [], slots: [{ id: 'S1', windows: [{ start: 0, end: 24 * H }] }],
    workforcePools: [], zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 }, nowSeconds: 0, ...partial,
  }
}

describe('HUM-01 · la référence déterministe place deux travaux à 6 h et le troisième à 7 h', () => {
  it('respecte l’effectif de deux personnes sur trois machines', () => {
    const ops = ['t1', 't2', 't3'].map(id => op({
      id,
      slotIds: [`S-${id}`],
      phaseDurations: { setup: 0, startup: 0, run: H, unallocated: 0 },
      workforce: [{ poolId: 'equipe', count: 1 }],
      workforcePhases: [{ poolId: 'equipe', setup: 0, startup: 0, run: 1 }],
      createdSeconds: 0,
    }))
    const input = base({
      horizonSeconds: 12 * H,
      operations: ops,
      slots: ['S-t1', 'S-t2', 'S-t3'].map(id => ({ id, windows: [{ start: 0, end: 12 * H }] })),
      workforcePools: [{ poolId: 'equipe', start: 6 * H, end: 12 * H, headcount: 2 }],
    })
    // Fenêtres des slots commencent à 6 h.
    const input2 = { ...input, slots: input.slots.map(s => ({ ...s, windows: [{ start: 6 * H, end: 12 * H }] })) }
    const ref = construireReference(input2)
    const debuts = ref.segments.map(s => s.start).sort((a, b) => a - b)
    expect(debuts).toEqual([6 * H, 6 * H, 7 * H])
    expect(ref.unplaced).toEqual([])
  })
})

describe('PRI-01 · priorités configurables et explicables', () => {
  const ctx: ContextePriorite = { ordre: ORDRE_INITIAL, finAuPlusTot: () => 4 * H }

  it('l’urgence passe avant l’échéance, l’ancienneté départage sinon, l’UUID fixe le reste', () => {
    const urgent = op({ id: 'b', urgent: true, dueSeconds: 20 * H })
    const ancien = op({ id: 'a', createdSeconds: 1, dueSeconds: 2 * H })
    // urgence (rang 3) avant échéance (rang 5)
    expect(comparerPriorite(urgent, ancien, ctx)).toBeLessThan(0)
    // même urgence : échéance la plus proche d'abord
    const tot = op({ id: 'c', dueSeconds: 5 * H, createdSeconds: 9 })
    expect(comparerPriorite(ancien, tot, ctx)).toBeLessThan(0)
    // sans échéance, le critère d'échéance passe en dernier de sa classe
    const sansDue = op({ id: 'd', createdSeconds: 0 })
    expect(comparerPriorite(ancien, sansDue, ctx)).toBeLessThan(0)
    // ex æquo total : identifiant stable
    const x = op({ id: 'aaa' })
    const y = op({ id: 'bbb' })
    expect(comparerPriorite(x, y, ctx)).toBeLessThan(0)
    expect(comparerPriorite(y, x, ctx)).toBeGreaterThan(0)
  })

  it('inverser l’ordre de deux critères change le résultat et s’explique', () => {
    const a = op({ id: 'a', urgent: false, dueSeconds: 3 * H, createdSeconds: 0 })
    const b = op({ id: 'b', urgent: true, dueSeconds: 30 * H, createdSeconds: 5 })
    const ordreNormal = comparerPriorite(a, b, ctx)
    const ordreInverse: ContextePriorite = { ...ctx, ordre: ['started', 'locked', 'echeance', 'urgence', 'risqueRetard', 'anciennete'] }
    const inverse = comparerPriorite(a, b, ordreInverse)
    expect(ordreNormal).toBeGreaterThan(0) // b urgent passe devant a
    expect(inverse).toBeLessThan(0) // a a l'échéance la plus proche passe devant
    expect(explicationDepartage(a, b, ordreInverse).some(l => l.startsWith('echeance'))).toBe(true)
  })

  it('commencé et verrouillé restent prioritaires quels que soient les rangs métier', () => {
    const commence = op({ id: 'a', started: true, urgent: false })
    const verrouille = op({ id: 'b', locked: { start: 0, end: H }, urgent: false })
    const ordinaire = op({ id: 'c', urgent: true })
    expect(comparerPriorite(commence, ordinaire, ctx)).toBeLessThan(0)
    expect(comparerPriorite(verrouille, ordinaire, ctx)).toBeLessThan(0)
  })
})

describe('HOR-01 · zones à la seconde près et GNT-01 · translation stricte', () => {
  it('24 h et 72 h à une seconde près', () => {
    expect(zoneTouchee(24 * H - 1, 24 * H, ZONES_INITIALES)).toBe('gelee')
    expect(zoneTouchee(24 * H, 24 * H + 1, ZONES_INITIALES)).toBe('limitee')
    expect(zoneTouchee(72 * H - 1, 72 * H, ZONES_INITIALES)).toBe('limitee')
    expect(zoneTouchee(72 * H, 72 * H + 1, ZONES_INITIALES)).toBe('libre')
    // un segment à cheval sur 24 h touche la zone gelée (la plus restrictive)
    expect(zoneTouchee(24 * H - 1, 24 * H + 1, ZONES_INITIALES)).toBe('gelee')
  })

  it('translation de +1 h : mêmes intervalles et écarts, segments 8–10 et 11–12 deviennent 9–11 et 12–13', () => {
    const segments = [
      { operationId: 'a', slotId: 'S1', start: 8 * H, end: 10 * H },
      { operationId: 'a', slotId: 'S1', start: 11 * H, end: 12 * H },
    ]
    const input = base({ operations: [op({ id: 'a', interruptible: true, durationSeconds: 3 * H })] })
    const r = translationStricte(segments, H, { ...input, segments })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.segments).toEqual([
        { operationId: 'a', slotId: 'S1', start: 9 * H, end: 11 * H },
        { operationId: 'a', slotId: 'S1', start: 12 * H, end: 13 * H },
      ])
    }
  })

  it('refus intégral sur collision, fermeture ou entrée dans le gel', () => {
    const input = base({
      operations: [op({ id: 'a', durationSeconds: H }), op({ id: 'b', durationSeconds: H })],
      segments: [
        { operationId: 'a', slotId: 'S1', start: 8 * H, end: 9 * H },
        { operationId: 'b', slotId: 'S1', start: 9 * H, end: 10 * H },
      ],
    })
    // a + 1 h chevauche b : toute la commande est rejetée.
    const collision = translationStricte([input.segments[0]!], H, input)
    expect(collision.ok).toBe(false)
    // entrée dans la zone gelée : rejet FROZEN_WINDOW
    const gelee = translationStricte([{ operationId: 'b', slotId: 'S1', start: 2 * H, end: 3 * H }], -2 * H, { ...input, zones: ZONES_INITIALES })
    expect(gelee.ok).toBe(false)
    if (!gelee.ok) expect(gelee.violations.some(v => v.code === 'FROZEN_WINDOW')).toBe(true)
    // hors horizon
    const horizon = translationStricte([input.segments[1]!], 20 * H, input)
    expect(horizon.ok).toBe(false)
  })
})
