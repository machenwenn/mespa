// MES-011 : commandes de planning manuel du domaine (GNT-01, HOR-01, HIS-01, verrous).
// Fonctions pures, données explicites, secondes relatives à une origine stable.

import { describe, expect, it } from 'vitest'

import type { PlanOperation, PlanSegment } from '../src/plan.js'
import {
  commanderDeplacement,
  previsualiserRestauration,
  validerPoseVerrou,
  validerRetraitVerrou,
  type ContextePlanification,
  type VerrouManuel,
} from '../src/planning.js'
import { ZONES_INITIALES } from '../src/zones.js'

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

describe('GNT-01 · commande de déplacement manuel (translation stricte)', () => {
  it('déplace deux segments avec un même delta en conservant intervalles, écarts, durées et slots', () => {
    const segments = [seg('a', 80 * H, 82 * H), seg('a', 83 * H, 84 * H)]
    const ctx = contexte({ operations: [op({ id: 'a', interruptible: true, durationSeconds: 3 * H })] })
    const r = commanderDeplacement(ctx, segments, 'a', 81 * H)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.deltaSeconds).toBe(H)
      const deplaces = r.segments.filter(s => s.operationId === 'a')
      expect(deplaces).toEqual([seg('a', 81 * H, 83 * H), seg('a', 84 * H, 85 * H)])
      // Mêmes durées et même écart entre segments.
      expect(deplaces[1]!.start - deplaces[0]!.end).toBe(segments[1]!.start - segments[0]!.end)
      expect(deplaces.every(s => s.slotId === 'S1')).toBe(true)
      expect(deplaces.reduce((s, x) => s + (x.end - x.start), 0)).toBe(3 * H)
    }
  })

  it('refuse intégralement la commande sur collision, sans application partielle', () => {
    const segments = [seg('a', 80 * H, 81 * H), seg('b', 81 * H, 82 * H)]
    const ctx = contexte({ operations: [op({ id: 'a' }), op({ id: 'b' })] })
    const r = commanderDeplacement(ctx, segments, 'a', 81 * H)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.violations.some(v => v.code === 'RESOURCE_CAPACITY')).toBe(true)
    // Aucun segment modifié n'est retourné : la commande est rejetée en entier.
    expect(segments).toEqual([seg('a', 80 * H, 81 * H), seg('b', 81 * H, 82 * H)])
  })

  it('refuse un déplacement sur une fermeture (capacité calendaire)', () => {
    const segments = [seg('a', 80 * H, 81 * H)]
    const ctx = contexte({
      operations: [op({ id: 'a' })],
      slots: [{ id: 'S1', windows: [{ start: 0, end: 82 * H }, { start: 83 * H, end: 200 * H }] }],
    })
    const r = commanderDeplacement(ctx, segments, 'a', 82 * H)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.violations.some(v => v.code === 'CALENDAR_CAPACITY')).toBe(true)
  })

  it('refuse une opération verrouillée et une opération non placée', () => {
    const segments = [seg('a', 80 * H, 81 * H)]
    const verrouille = contexte({ operations: [op({ id: 'a', locked: { start: 80 * H, end: 81 * H } })] })
    expect(commanderDeplacement(verrouille, segments, 'a', 90 * H).ok).toBe(false)
    const nonPlacee = contexte({ operations: [op({ id: 'a' })] })
    const r = commanderDeplacement(nonPlacee, [], 'a', 90 * H)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.violations[0]!.code).toBe('UNESTIMATED_OPERATION')
  })

  it('refuse l’entrée dans la zone gelée (HOR-01) mais conserve les engagements antérieurs', () => {
    // b est déjà engagée dans le gel : sa présence ne bloque pas le déplacement de a.
    const segments = [seg('a', 80 * H, 81 * H), seg('b', 2 * H, 3 * H)]
    const ctx = contexte({
      operations: [op({ id: 'a' }), op({ id: 'b' })],
      zones: ZONES_INITIALES,
    })
    const versLeGel = commanderDeplacement(ctx, segments, 'a', 2 * H)
    expect(versLeGel.ok).toBe(false)
    if (!versLeGel.ok) expect(versLeGel.violations.some(v => v.code === 'FROZEN_WINDOW')).toBe(true)
    // Déplacement de a dans la zone libre : le segment gelé de b, inchangé, est conservé.
    const libre = commanderDeplacement(ctx, segments, 'a', 90 * H)
    expect(libre.ok).toBe(true)
  })

  it('revalide les effectifs par phase du plan recomposé (un seul opérateur)', () => {
    const phases = { setup: 0, startup: 0, run: H, unallocated: 0 }
    const segments = [
      { ...seg('a', 80 * H, 81 * H, 'S1'), phases },
      { ...seg('b', 90 * H, 91 * H, 'S2'), phases },
    ]
    const ctx = contexte({
      operations: [
        op({
          id: 'a', slotIds: ['S1'], phaseDurations: phases,
          workforce: [{ poolId: 'equipe', count: 1 }],
          workforcePhases: [{ poolId: 'equipe', setup: 0, startup: 0, run: 1 }],
        }),
        op({
          id: 'b', slotIds: ['S2'], phaseDurations: phases,
          workforce: [{ poolId: 'equipe', count: 1 }],
          workforcePhases: [{ poolId: 'equipe', setup: 0, startup: 0, run: 1 }],
        }),
      ],
      slots: [
        { id: 'S1', windows: [{ start: 0, end: 200 * H }] },
        { id: 'S2', windows: [{ start: 0, end: 200 * H }] },
      ],
      workforcePools: [{ poolId: 'equipe', start: 0, end: 200 * H, headcount: 1 }],
    })
    // Amener b en même temps que a dépasse l'effectif d'une personne.
    const r = commanderDeplacement(ctx, segments, 'b', 80 * H)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.violations.some(v => v.code === 'WORKFORCE_CAPACITY')).toBe(true)
  })

  it('revalide la précédence et le délai minimal du plan recomposé', () => {
    const segments = [seg('pred', 80 * H, 81 * H), seg('a', 85 * H, 86 * H)]
    const ctx = contexte({
      operations: [op({ id: 'pred' }), op({ id: 'a', predecessorId: 'pred', minDelaySeconds: 2 * H })],
    })
    const r = commanderDeplacement(ctx, segments, 'a', 81 * H)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.violations.some(v => v.code === 'PREDECESSOR_NOT_SCHEDULABLE')).toBe(true)
  })
})

describe('Verrous manuels (REQ-GANTT-004)', () => {
  const verrou: VerrouManuel = {
    id: 'v1', operationId: 'a', slotId: 'S1', startSeconds: 80 * H, endSeconds: 81 * H,
    auteurId: 'acteur-1', motif: 'Créneau confirmé', version: 3, creeLeSeconds: 0,
  }

  it('exige un motif, une opération placée et l’absence de verrou existant', () => {
    const segments = [seg('a', 80 * H, 82 * H), seg('a', 83 * H, 84 * H)]
    const ctx = contexte({ operations: [op({ id: 'a', interruptible: true, durationSeconds: 3 * H })] })
    expect(validerPoseVerrou(ctx, segments, [], 'a', '  ')).toMatchObject({ ok: false })
    expect(validerPoseVerrou(ctx, [], [], 'a', 'motif')).toMatchObject({ ok: false })
    expect(validerPoseVerrou(ctx, segments, [verrou], 'a', 'motif')).toMatchObject({ ok: false })
    const pose = validerPoseVerrou(ctx, segments, [], 'a', 'Créneau confirmé avec l’atelier')
    expect(pose.ok).toBe(true)
    if (pose.ok) {
      // Périmètre = enveloppe des segments ; slot mémorisé car monoslot.
      expect(pose.perimetre).toEqual({ operationId: 'a', slotId: 'S1', startSeconds: 80 * H, endSeconds: 84 * H })
    }
  })

  it('ne mémorise pas de slot pour une opération multislot', () => {
    const segments = [seg('a', 80 * H, 81 * H, 'S1'), seg('a', 82 * H, 83 * H, 'S2')]
    const ctx = contexte({
      operations: [op({ id: 'a', interruptible: true, durationSeconds: 2 * H, slotIds: ['S1', 'S2'] })],
      slots: [
        { id: 'S1', windows: [{ start: 0, end: 200 * H }] },
        { id: 'S2', windows: [{ start: 0, end: 200 * H }] },
      ],
    })
    const pose = validerPoseVerrou(ctx, segments, [], 'a', 'motif')
    expect(pose.ok).toBe(true)
    if (pose.ok) expect(pose.perimetre.slotId).toBeUndefined()
  })

  it('exige un motif et un verrou existant pour le retrait', () => {
    expect(validerRetraitVerrou(verrou, '')).toMatchObject({ ok: false })
    expect(validerRetraitVerrou(undefined, 'motif')).toMatchObject({ ok: false })
    expect(validerRetraitVerrou(verrou, 'Levée approuvée par le superviseur')).toMatchObject({ ok: true })
  })
})

describe('HIS-01 · prévisualisation de restauration', () => {
  it('propose une ancienne version quand les contraintes actuelles la permettent encore', () => {
    const actives = [seg('a', 90 * H, 91 * H)]
    const cibles = [seg('a', 80 * H, 81 * H)]
    const ctx = contexte({ operations: [op({ id: 'a' })] })
    const r = previsualiserRestauration(ctx, actives, cibles)
    expect(r).toEqual({ ok: true, segments: cibles })
  })

  it('refuse la restauration si une maintenance est apparue sur les segments cibles', () => {
    const actives = [seg('a', 90 * H, 91 * H)]
    const cibles = [seg('a', 80 * H, 81 * H)]
    // La fenêtre ouverte actuelle exclut l'intervalle cible (maintenance apparue).
    const ctx = contexte({
      operations: [op({ id: 'a' })],
      slots: [{ id: 'S1', windows: [{ start: 0, end: 79 * H }, { start: 82 * H, end: 200 * H }] }],
    })
    const r = previsualiserRestauration(ctx, actives, cibles)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.violations.some(v => v.code === 'CALENDAR_CAPACITY')).toBe(true)
  })

  it('conserve les engagements inchangés en zone gelée lors de la prévisualisation', () => {
    const actives = [seg('a', 90 * H, 91 * H), seg('b', 2 * H, 3 * H)]
    const cibles = [seg('a', 80 * H, 81 * H), seg('b', 2 * H, 3 * H)]
    const ctx = contexte({ operations: [op({ id: 'a' }), op({ id: 'b' })], zones: ZONES_INITIALES })
    const r = previsualiserRestauration(ctx, actives, cibles)
    expect(r.ok).toBe(true)
  })
})
