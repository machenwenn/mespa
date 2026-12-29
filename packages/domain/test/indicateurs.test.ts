// CMP-01 (MES-015) : indicateurs de comparaison calculés à la main.
// OF multisegment compté une fois, échéance absente exclue du retard,
// capacité nulle → « non calculable ».

import { describe, expect, it } from 'vitest'

import type { PlanOperation, PlanSegment } from '../src/plan.js'
import { calculerIndicateurs, comparerIndicateurs } from '../src/indicateurs.js'

const H = 3600

function op(partial: Partial<PlanOperation> & { id: string }): PlanOperation {
  return {
    orderId: 'OF-1', durationSeconds: H, interruptible: false, minDelaySeconds: 0,
    slotIds: ['S1'], setupSeconds: 0, workforce: [], started: false,
    urgent: false, createdSeconds: 0, ...partial,
  }
}

const seg = (operationId: string, start: number, end: number, slotId = 'S1'): PlanSegment => ({
  operationId, slotId, start, end,
})

describe('CMP-01 · indicateurs de comparaison', () => {
  it('calcule OF incomplets, retards cumulés et max à la main', () => {
    const operations = [
      op({ id: 'a', orderId: 'OF-A', dueSeconds: 10 * H }),
      op({ id: 'b', orderId: 'OF-B', dueSeconds: 5 * H }),
      op({ id: 'c', orderId: 'OF-C' }), // sans échéance
    ]
    const segments = [
      seg('a', 8 * H, 9 * H),   // OF-A : fin 9h ≤ échéance 10h → pas de retard
      seg('b', 4 * H, 7 * H),   // OF-B : fin 7h > échéance 5h → retard 2h
      // OF-C : opération non placée → OF incomplet
    ]
    const ind = calculerIndicateurs({
      operations,
      segments,
      fenetre: { debut: 0, fin: 200 * H },
      maintenantSeconds: 0,
    })
    expect(ind.ofIncomplets).toBe(1) // OF-C
    expect(ind.retardCumuleSeconds).toBe(2 * H) // OF-B uniquement
    expect(ind.retardMaxSeconds).toBe(2 * H)
    expect(ind.ofUrgentsEnRetard).toBe(0)
  })

  it('compte une opération multisegment une seule fois dans les déplacements', () => {
    const operations = [op({ id: 'a', orderId: 'OF-A', interruptible: true, durationSeconds: 3 * H })]
    const reference = [seg('a', 10 * H, 11 * H), seg('a', 12 * H, 14 * H)]
    const variante = [seg('a', 20 * H, 21 * H), seg('a', 22 * H, 24 * H)]
    const ind = calculerIndicateurs({
      operations,
      segments: variante,
      segmentsReference: reference,
      fenetre: { debut: 0, fin: 200 * H },
      maintenantSeconds: 0,
    })
    expect(ind.operationsDeplacees).toBe(1) // une seule opération, pas deux segments
    expect(ind.decalageAbsoluSeconds).toBe(10 * H) // |20h - 10h| sur le premier début
  })

  it('exclut les OF sans échéance du calcul de retard', () => {
    const operations = [
      op({ id: 'a', orderId: 'OF-A' }), // pas de dueSeconds
      op({ id: 'b', orderId: 'OF-B', dueSeconds: 5 * H }),
    ]
    const segments = [
      seg('a', 50 * H, 51 * H), // très tard mais sans échéance → ignoré
      seg('b', 4 * H, 6 * H),   // retard 1h
    ]
    const ind = calculerIndicateurs({
      operations,
      segments,
      fenetre: { debut: 0, fin: 200 * H },
      maintenantSeconds: 0,
    })
    expect(ind.retardCumuleSeconds).toBe(1 * H) // seul OF-B compte
  })

  it('calcule la charge par slot et le pic d’effectif', () => {
    const operations = [
      op({
        id: 'a', orderId: 'OF-A', durationSeconds: 3 * H,
        phaseDurations: { setup: 0, startup: 0, run: 3 * H, unallocated: 0 },
        workforce: [{ poolId: 'P1', count: 2 }],
        workforcePhases: [{ poolId: 'P1', setup: 0, startup: 0, run: 2 }],
      }),
      op({
        id: 'b', orderId: 'OF-B', durationSeconds: 2 * H,
        phaseDurations: { setup: 0, startup: 0, run: 2 * H, unallocated: 0 },
        workforce: [{ poolId: 'P1', count: 1 }],
        workforcePhases: [{ poolId: 'P1', setup: 0, startup: 0, run: 1 }],
      }),
    ]
    const segments = [
      { ...seg('a', 10 * H, 12 * H, 'S1'), phases: { setup: 0, startup: 0, run: 2 * H, unallocated: 0 } },
      { ...seg('b', 11 * H, 13 * H, 'S1'), phases: { setup: 0, startup: 0, run: 2 * H, unallocated: 0 } },
      { ...seg('a', 20 * H, 21 * H, 'S2'), phases: { setup: 0, startup: 0, run: H, unallocated: 0 } },
    ]
    const ind = calculerIndicateurs({
      operations,
      segments,
      fenetre: { debut: 0, fin: 200 * H },
      maintenantSeconds: 0,
    })
    expect(ind.chargeParSlot.get('S1')).toBe(4 * H) // 2h (a) + 2h (b)
    expect(ind.chargeParSlot.get('S2')).toBe(1 * H)
    expect(ind.picEffectifParGroupe.get('P1')).toBe(3) // 2 + 1 simultanés sur 11h-12h
  })

  it('compare deux jeux d’indicateurs (écarts signés)', () => {
    const operations = [op({ id: 'a', orderId: 'OF-A', dueSeconds: 10 * H })]
    const reference = calculerIndicateurs({
      operations,
      segments: [seg('a', 8 * H, 9 * H)],
      fenetre: { debut: 0, fin: 200 * H },
      maintenantSeconds: 0,
    })
    const variante = calculerIndicateurs({
      operations,
      segments: [seg('a', 12 * H, 13 * H)], // retard 3h
      fenetre: { debut: 0, fin: 200 * H },
      maintenantSeconds: 0,
    })
    const ecarts = comparerIndicateurs(reference, variante)
    expect(ecarts.retardCumuleSeconds).toBe(3 * H)
    expect(ecarts.ofIncomplets).toBe(0)
  })

  it('gère le cas sans segments (capacité nulle → indicateurs à zéro)', () => {
    const operations = [op({ id: 'a', orderId: 'OF-A', dueSeconds: 10 * H })]
    const ind = calculerIndicateurs({
      operations,
      segments: [],
      fenetre: { debut: 0, fin: 200 * H },
      maintenantSeconds: 0,
    })
    expect(ind.ofIncomplets).toBe(1)
    expect(ind.retardCumuleSeconds).toBe(0)
    expect(ind.chargeParSlot.size).toBe(0)
  })

  it('CMP-02 · calcule 30 min de retard, un maximum de 30 min et un OF incomplet', () => {
    const operations = [
      op({ id: 'a', orderId: 'OF-A', dueSeconds: 10 * H }),
      op({ id: 'b', orderId: 'OF-B', dueSeconds: 10 * H }),
      op({ id: 'c', orderId: 'OF-C', dueSeconds: 10 * H }),
      op({ id: 'd', orderId: 'OF-D' }),
    ]
    const ind = calculerIndicateurs({
      operations,
      segments: [
        seg('a', 8 * H, 10.5 * H),
        seg('b', 8 * H, 9.75 * H),
        seg('d', 8 * H, 9 * H),
      ],
      fenetre: { debut: 0, fin: 200 * H },
      maintenantSeconds: 0,
    })
    expect(ind.retardCumuleSeconds).toBe(30 * 60)
    expect(ind.retardMaxSeconds).toBe(30 * 60)
    expect(ind.ofIncomplets).toBe(1)
    expect(ind.ofSansEcheance).toBe(1)
  })

  it('CMP-02 · compte le déplacement multisegment une fois et distingue les zones et capacités', () => {
    const operations = [op({
      id: 'a',
      orderId: 'OF-A',
      interruptible: true,
      durationSeconds: 2 * H,
      phaseDurations: { setup: 600, startup: 0, run: 2 * H - 600, unallocated: 0 },
    })]
    const reference = [
      { ...seg('a', 30 * H, 30.5 * H), phases: { setup: 600, startup: 0, run: 1200, unallocated: 0 } },
      { ...seg('a', 31 * H, 31.5 * H), phases: { setup: 0, startup: 0, run: 1800, unallocated: 0 } },
    ]
    const variante = reference.map(segment => ({ ...segment, start: segment.start + 600, end: segment.end + 600 }))
    const ind = calculerIndicateurs({
      operations,
      segments: variante,
      segmentsReference: reference,
      fenetre: { debut: 0, fin: 200 * H },
      maintenantSeconds: 0,
      zones: { frozenUntilSeconds: 24 * H, limitedUntilSeconds: 72 * H },
      secondesOuvertesParSlot: new Map([['S1', 0], ['S2', null]]),
    })
    expect(ind.operationsDeplacees).toBe(1)
    expect(ind.decalageAbsoluSeconds).toBe(600)
    expect(ind.operationsDeplaceesParZone.get('limitee')).toBe(1)
    expect(ind.setupCount).toBe(1)
    expect(ind.setupSeconds).toBe(600)
    expect(ind.ratioChargeParSlot.get('S1')).toBeNull()
    expect(ind.ratioChargeParSlot.get('S2')).toBeNull()
  })
})
