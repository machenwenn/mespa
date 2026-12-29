import { describe, expect, it } from 'vitest'

import {
  buildWorkforceCurve,
  computeSlotLoads,
  horizontalSlice,
  keyboardAction,
  proposeTranslation,
  verticalSlice,
  visibleSegments,
} from '../src/gantt.js'
import type { PlanOperation } from '../src/plan.js'
import { commanderAffectationInitiale, type ContextePlanification } from '../src/planning.js'

const H = 3_600_000
const origin = Date.UTC(2027, 0, 11, 7)
const at = (hours: number) => new Date(origin + hours * H).toISOString()

describe('GNT-02 · proposition de translation et clavier', () => {
  it('translate tous les segments, y compris hors écran, sans changer leur géométrie', () => {
    const segments = [
      { operationId: 'op', slotId: 'slot', startAt: at(8), endAt: at(10) },
      { operationId: 'op', slotId: 'slot', startAt: at(11), endAt: at(12) },
      { operationId: 'other', slotId: 'slot', startAt: at(20), endAt: at(21) },
    ]
    const result = proposeTranslation(segments, 'op', at(9))
    expect(result?.deltaSeconds).toBe(3600)
    expect(result?.segments.filter(segment => segment.operationId === 'op')).toEqual([
      { operationId: 'op', slotId: 'slot', startAt: at(9), endAt: at(11) },
      { operationId: 'op', slotId: 'slot', startAt: at(12), endAt: at(13) },
    ])
    expect(result?.segments.find(segment => segment.operationId === 'other')).toEqual(segments[2])
    expect(proposeTranslation(segments, 'op', new Date(Date.parse(at(9)) + 1).toISOString())).toBeNull()
  })

  it('utilise le même delta au clavier et conserve les deux instants locaux ambigus comme UTC distincts', () => {
    expect(keyboardAction({ key: 'ArrowRight' })).toEqual({ type: 'move', deltaSeconds: 3600 })
    expect(keyboardAction({ key: 'ArrowLeft', shiftKey: true })).toEqual({ type: 'move', deltaSeconds: -86400 })
    expect(keyboardAction({ key: 'Enter' })).toEqual({ type: 'apply' })
    expect(keyboardAction({ key: 'Escape' })).toEqual({ type: 'cancel' })
    const first = Date.parse('2027-10-31T02:30:00+02:00')
    const second = Date.parse('2027-10-31T02:30:00+01:00')
    expect(second - first).toBe(H)
    const local = new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    expect(local.format(new Date(first))).toBe(local.format(new Date(second)))
    const result = proposeTranslation([
      { operationId: 'op', slotId: 'slot', startAt: new Date(first).toISOString(), endAt: new Date(first + H).toISOString() },
    ], 'op', new Date(second).toISOString())
    expect(result?.deltaSeconds).toBe(3600)
    expect(result?.segments[0]).toMatchObject({
      startAt: new Date(second).toISOString(),
      endAt: new Date(second + H).toISOString(),
    })
  })
})

describe('GNT-02 · virtualisation et agrégats bornés', () => {
  it('borne les lignes, les colonnes et les segments rendus sur 5 000 segments', () => {
    const rows = verticalSlice({ scrollTop: 48 * 100, viewportHeight: 240, rowHeight: 48, rowCount: 200, overscan: 2 })
    expect(rows).toEqual({ startIndex: 98, endIndex: 108, totalHeight: 9600 })
    const columns = horizontalSlice({ scrollLeft: 1000, viewportWidth: 500, fromMs: origin, toMs: origin + 30 * 24 * H, pixelsPerMs: 0.001, overscanPx: 50 })
    expect(columns.fromMs).toBe(origin + 950_000)
    expect(columns.toMs).toBe(origin + 1_550_000)
    const segments = Array.from({ length: 5000 }, (_, index) => ({
      operationId: `op-${index}`,
      slotId: `slot-${index % 200}`,
      startAt: new Date(origin + index * 1000).toISOString(),
      endAt: new Date(origin + index * 1000 + 5000).toISOString(),
    }))
    const visible = visibleSegments(segments, new Set(['slot-0', 'slot-1']), origin + 1000, origin + 3000)
    expect(visible.length).toBeGreaterThan(0)
    expect(visible.length).toBeLessThan(30)
    expect(visible.every(segment => ['slot-0', 'slot-1'].includes(segment.slotId))).toBe(true)
    expect(visible.some(segment => Date.parse(segment.startAt) < origin + 1000 && Date.parse(segment.endAt) > origin + 1000)).toBe(true)
  })

  it('coupe la charge à la fenêtre et distingue capacité absente et nulle', () => {
    const loads = computeSlotLoads({
      segments: [{ operationId: 'op', slotId: 'slot', startAt: at(8), endAt: at(12) }],
      windowsBySlot: new Map([
        ['slot', [{ startAt: at(9), endAt: at(11) }]],
        ['zero', []],
        ['unknown', null],
      ]),
      fromMs: Date.parse(at(9)),
      toMs: Date.parse(at(10)),
    })
    expect(loads.find(load => load.slotId === 'slot')).toMatchObject({ loadSeconds: 3600, availableSeconds: 3600, capacityState: 'available', utilizationRatio: 1 })
    expect(loads.find(load => load.slotId === 'zero')).toMatchObject({ availableSeconds: 0, capacityState: 'zero', utilizationRatio: null })
    expect(loads.find(load => load.slotId === 'unknown')).toMatchObject({ availableSeconds: null, capacityState: 'unknown', utilizationRatio: null })
  })

  it('calcule la courbe des effectifs par phase sur les bornes coupées et signale une phase absente', () => {
    const curve = buildWorkforceCurve({
      operations: [
        { operationId: 'op', workforcePhases: [{ poolId: 'pool', setup: 1, startup: 2, run: 3 }] },
        { operationId: 'legacy', workforcePhases: [{ poolId: 'pool', setup: 0, startup: 0, run: 1 }] },
      ],
      segments: [
        { operationId: 'op', slotId: 'slot', startAt: at(8), endAt: at(14), phases: { setup: 7200, startup: 7200, run: 7200, unallocated: 0 } },
        { operationId: 'legacy', slotId: 'slot', startAt: at(20), endAt: at(21) },
      ],
      pools: [{ poolId: 'pool', startAt: at(9), endAt: at(13), headcount: 3 }],
      fromMs: Date.parse(at(9)),
      toMs: Date.parse(at(21)),
    })
    expect(curve.find(interval => interval.startMs === Date.parse(at(9)) && interval.endMs === Date.parse(at(10)))).toMatchObject({ demand: 1, available: 3, status: 'ok' })
    expect(curve.find(interval => interval.startMs === Date.parse(at(10)) && interval.endMs === Date.parse(at(12)))).toMatchObject({ demand: 2, available: 3, status: 'ok' })
    expect(curve.find(interval => interval.startMs === Date.parse(at(12)) && interval.endMs === Date.parse(at(13)))).toMatchObject({ demand: 3, available: 3, status: 'ok' })
    expect(curve.find(interval => interval.startMs === Date.parse(at(20)))).toMatchObject({ demand: null, available: null, status: 'unknown' })
  })
})

describe('GNT-02 · affectation initiale du domaine', () => {
  const operation: PlanOperation = {
    id: 'op',
    orderId: 'order',
    durationSeconds: 10_800,
    interruptible: false,
    minDelaySeconds: 0,
    slotIds: ['slot'],
    setupSeconds: 3600,
    phaseDurations: { setup: 3600, startup: 3600, run: 3600, unallocated: 0 },
    workforce: [],
    workforcePhases: [],
    started: false,
    createdSeconds: 0,
  }
  const context: ContextePlanification = {
    origineUtcMs: origin,
    horizonSeconds: 200 * 3600,
    operations: [operation],
    slots: [{ id: 'slot', windows: [{ start: 0, end: 200 * 3600 }] }],
    workforcePools: [],
    zones: { frozenUntilSeconds: 24 * 3600, limitedUntilSeconds: 72 * 3600 },
    nowSeconds: 0,
  }

  it('calcule la fin depuis la charge figée et refusé un slot inéligible ou une opération déjà placée', () => {
    const assigned = commanderAffectationInitiale(context, [], 'op', 'slot', 80 * 3600)
    expect(assigned).toMatchObject({ ok: true, created: { start: 80 * 3600, end: 83 * 3600, slotId: 'slot' } })
    expect(commanderAffectationInitiale(context, [], 'op', 'other', 80 * 3600)).toMatchObject({ ok: false })
    expect(commanderAffectationInitiale(context, [{ operationId: 'op', slotId: 'slot', start: 80 * 3600, end: 83 * 3600 }], 'op', 'slot', 90 * 3600)).toMatchObject({ ok: false })
  })

  it('autorise seulement la commande initiale explicite en zone gelée et revalide les fermetures', () => {
    expect(commanderAffectationInitiale(context, [], 'op', 'slot', 2 * 3600)).toMatchObject({ ok: true })
    const closed: ContextePlanification = {
      ...context,
      slots: [{ id: 'slot', windows: [{ start: 0, end: 81 * 3600 }, { start: 84 * 3600, end: 200 * 3600 }] }],
    }
    expect(commanderAffectationInitiale(closed, [], 'op', 'slot', 80 * 3600)).toMatchObject({ ok: false })
  })
})
