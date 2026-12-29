// MES-008 : référence déterministe (HUM-01), priorités (PRI-01) et zones (HOR-01, GNT-01).

import { describe, expect, it } from 'vitest'

import type { PlanInput, PlanOperation } from '../src/plan.js'
import { construireReference } from '../src/reference.js'
import { comparerPriorite, explicationDepartage, ORDRE_INITIAL, type ContextePriorite } from '../src/priorites.js'
import { translationStricte, zoneTouchee, ZONES_INITIALES } from '../src/zones.js'
import { verifierPlan } from '../src/verificateur.js'
import { reservationPlanOperation } from '../src/verification-shared.js'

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

describe('SEQ-01 · la référence respecte les prédécesseurs avant les départages de priorité', () => {
  it('place le prédécesseur même lorsque son identifiant le classe après son successeur', () => {
    const predecessor = op({ id: 'z-predecessor', durationSeconds: H })
    const successor = op({
      id: 'a-successor',
      durationSeconds: H,
      predecessors: [{ id: predecessor.id, minDelaySeconds: 0 }],
    })
    const reference = construireReference(base({ operations: [successor, predecessor] }))
    expect(reference.unplaced).toEqual([])
    expect(reference.ordre).toEqual([predecessor.id, successor.id])
    expect(reference.segments.map(segment => [segment.operationId, segment.start])).toEqual([
      [predecessor.id, 0],
      [successor.id, H],
    ])
  })

  it('place les prédécesseurs de plusieurs successeurs protégés dans des OF distincts', () => {
    const operations = ['A', 'B'].flatMap(order => {
      const predecessor = op({
        id: `${order}-predecessor`,
        orderId: `OF-${order}`,
        durationSeconds: H,
        slotIds: [`S-${order}`],
      })
      const successor = op({
        id: `${order}-successor`,
        orderId: `OF-${order}`,
        durationSeconds: H,
        slotIds: [`S-${order}`],
        started: true,
        predecessors: [{ id: predecessor.id, minDelaySeconds: 0 }],
        referenceSegments: [{ operationId: `${order}-successor`, slotId: `S-${order}`, start: H, end: 2 * H }],
      })
      return [successor, predecessor]
    })
    const input = base({
      operations,
      slots: ['A', 'B'].map(order => ({ id: `S-${order}`, windows: [{ start: 0, end: 24 * H }] })),
    })

    const reference = construireReference(input)
    expect(reference.segments).toHaveLength(4)
    expect(reference.unplaced).toEqual([])
    expect(verifierPlan({ ...input, segments: reference.segments }).ok).toBe(true)
  })

  it('refuse un successeur placé au-delà du délai maximal de son prédécesseur', () => {
    const predecessor = op({
      id: 'z-predecessor',
      durationSeconds: H,
      started: true,
      referenceSegments: [{ operationId: 'z-predecessor', slotId: 'S1', start: 0, end: H }],
    })
    const blocker = op({
      id: 'y-blocker',
      durationSeconds: 2 * H,
      started: true,
      referenceSegments: [{ operationId: 'y-blocker', slotId: 'S1', start: H, end: 3 * H }],
    })
    const successor = op({
      id: 'a-successor',
      durationSeconds: H,
      predecessors: [{ id: predecessor.id, minDelaySeconds: 0, maxDelaySeconds: H }],
    })
    const input = base({ operations: [successor, blocker, predecessor] })

    const reference = construireReference(input)
    expect(reference.segments.some(segment => segment.operationId === successor.id)).toBe(false)
    expect(reference.unplaced).toContainEqual(expect.objectContaining({ operationId: successor.id }))
    const late = verifierPlan({
      ...input,
      segments: [
        ...predecessor.referenceSegments!,
        ...blocker.referenceSegments!,
        { operationId: successor.id, slotId: 'S1', start: 3 * H, end: 4 * H },
      ],
    })
    expect(late.violations).toContainEqual(expect.objectContaining({
      code: 'PREDECESSOR_NOT_SCHEDULABLE',
      operationId: successor.id,
    }))
  })
})

describe('HOR-01 · affectation initiale en zone gelée', () => {
  it('filtre uniquement le gel propre à l’affectation initiale à chaque placement', () => {
    const input = base({
      horizonSeconds: 48 * H,
      operations: [op({ id: 'a', durationSeconds: H })],
      slots: [{ id: 'S1', windows: [{ start: 0, end: 48 * H }] }],
      zones: { frozenUntilSeconds: 24 * H, limitedUntilSeconds: 24 * H },
      workforcePools: [{ poolId: 'equipe', start: 24 * H, end: 48 * H, headcount: 1 }],
    })
    const standard = construireReference(input)
    const initial = construireReference(input, undefined, { initialAssignment: true })
    expect(standard.segments[0]?.start).toBe(24 * H)
    expect(initial.unplaced).toEqual([])
    expect(initial.segments[0]?.start).toBe(0)
    const violations = verifierPlan({ ...input, segments: initial.segments }).violations
    expect(violations.length).toBeGreaterThan(0)
    expect(violations.every(violation => violation.code === 'FROZEN_WINDOW')).toBe(true)
  })
})

describe('SEQ-01 · réglage de la référence selon le voisin', () => {
  it('recalcule les durées et les phases depuis la clé initiale et les familles', () => {
    const operations = ['a', 'b', 'c'].map((id, index) => op({
      id,
      durationSeconds: 2 * H,
      setupKey: index === 2 ? 'Y' : 'X',
      setupSeconds: H,
      phaseDurations: { setup: H, startup: 0, run: H, unallocated: 0 },
      workforce: [{ poolId: 'equipe', count: 1 }],
      workforcePhases: [{ poolId: 'equipe', setup: 1, startup: 0, run: 1 }],
    }))
    const input = base({
      operations,
      slots: [{ id: 'S1', windows: [{ start: 0, end: 24 * H }], initialSetupKey: 'X' }],
      workforcePools: [{ poolId: 'equipe', start: 0, end: 24 * H, headcount: 1 }],
    })
    const reference = construireReference(input)
    expect(reference.unplaced).toEqual([])
    expect(reference.segments.map(segment => segment.phases?.setup)).toEqual([0, 0, H])
    expect(reference.segments.map(segment => segment.end - segment.start)).toEqual([H, H, 2 * H])
    expect(verifierPlan({ ...input, segments: reference.segments }).ok).toBe(true)
  })

  it('reprend la phase de l’opération quand le segment n’a pas de phases allouées', () => {
    const operations = ['a', 'b'].map((id, index) => op({
      id,
      durationSeconds: 2 * H,
      setupKey: index === 0 ? 'X' : 'Y',
      setupSeconds: H,
      phaseDurations: { setup: H, startup: 0, run: H, unallocated: 0 },
    }))
    const input = base({
      operations,
      slots: [{ id: 'S1', windows: [{ start: 0, end: 24 * H }], initialSetupKey: 'X' }],
    })
    const reference = construireReference(input)
    expect(reference.unplaced).toEqual([])
    expect(reference.segments.find(segment => segment.operationId === 'b')?.phases).toBeUndefined()
    expect(verifierPlan({ ...input, segments: reference.segments }).ok).toBe(true)
  })

  it('conserve le réglage initial historique quand le slot ne déclare aucune clé', () => {
    const operation = op({
      id: 'a-initial',
      durationSeconds: 2 * H,
      setupKey: 'X',
      setupSeconds: H,
      phaseDurations: { setup: H, startup: 0, run: H, unallocated: 0 },
    })
    const input = base({ operations: [operation] })
    const reference = construireReference(input)
    expect(reference.unplaced).toEqual([])
    expect(reference.segments).toHaveLength(1)
    expect(reference.segments[0]).toMatchObject({ start: 0, end: 2 * H })
    expect(verifierPlan({ ...input, segments: reference.segments }).ok).toBe(true)
  })

  it('utilise le voisin chronologique pour un réglage inséré avant un segment protégé', () => {
    const fixed = op({
      id: 'z-fixed',
      durationSeconds: H,
      setupKey: 'Y',
      setupSeconds: 0,
      phaseDurations: { setup: 0, startup: 0, run: H, unallocated: 0 },
      started: true,
      referenceSegments: [{
        operationId: 'z-fixed',
        slotId: 'S1',
        start: 4 * H,
        end: 5 * H,
        phases: { setup: 0, startup: 0, run: H, unallocated: 0 },
      }],
    })
    const inserted = op({
      id: 'a-inserted',
      durationSeconds: 2 * H,
      setupKey: 'X',
      setupSeconds: H,
      phaseDurations: { setup: H, startup: 0, run: H, unallocated: 0 },
    })
    const input = base({
      operations: [inserted, fixed],
      slots: [{ id: 'S1', windows: [{ start: 0, end: 24 * H }], initialSetupKey: 'X' }],
    })
    const reference = construireReference(input)
    expect(reference.unplaced).toEqual([])
    const segment = reference.segments.find(candidate => candidate.operationId === inserted.id)!
    expect([segment.start, segment.end, segment.phases?.setup]).toEqual([0, H, 0])
    expect(verifierPlan({ ...input, segments: reference.segments }).ok).toBe(true)
  })

  it('conserve le réglage de base d’une réservation lorsque le voisin change', () => {
    const fixed = reservationPlanOperation([{
      operationId: 'z-fixed',
      orderId: 'OF-2',
      sectionId: 'SECTION',
      slotId: 'S1',
      resourceId: 'R1',
      start: 4 * H,
      end: 5 * H,
      phases: { setup: 0, startup: 0, run: H, unallocated: 0 },
      fixed: true,
      setupKey: 'X',
      setupSeconds: 0,
      baseSetupSeconds: H,
      workforceNeeds: [],
      eligibleSlotIds: ['S1'],
      interruptible: false,
      started: true,
      createdSeconds: 0,
      external: false,
    }])
    const inserted = op({
      id: 'a-inserted',
      orderId: 'OF-1',
      durationSeconds: H,
      setupKey: 'Y',
      setupSeconds: 0,
      phaseDurations: { setup: 0, startup: 0, run: H, unallocated: 0 },
    })
    const input = base({
      operations: [inserted, fixed],
      slots: [{ id: 'S1', windows: [{ start: 0, end: 24 * H }], initialSetupKey: 'Y' }],
    })

    const reference = construireReference(input)
    expect(reference.segments.find(segment => segment.operationId === inserted.id)).toMatchObject({ start: 5 * H, end: 6 * H })
    expect(verifierPlan({ ...input, segments: reference.segments }).ok).toBe(true)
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
