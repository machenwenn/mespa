// CAL-01 : plages adjacentes, maintenance chevauchante, changement de cycle, jour férié,
// minuit et changements d'heure Europe/Paris. Bornes [début, fin[ en UTC.

import { describe, expect, it } from 'vitest'

import {
  capaciteCalendaireSecondes,
  fenetresOuvertes,
  fusionner,
  localVersUtc,
  segmenter,
  soustraireExceptions,
  travailConsommeSurPlages,
  type Cycle,
} from '../src/calendrier.js'

const PARIS = 'Europe/Paris'
const H = 3_600_000
const min = 60_000

describe('CAL-01 · résolution Europe/Paris', () => {
  it('résout une heure d’été et une heure d’hiver', () => {
    // 2027-07-11 12:00 heure d’été = 10:00 UTC ; 2027-01-11 12:00 hiver = 11:00 UTC.
    expect(localVersUtc(PARIS, { year: 2027, month: 7, day: 11, hour: 12, minute: 0 })).toEqual({ ok: true, utcMs: Date.UTC(2027, 6, 11, 10, 0) })
    expect(localVersUtc(PARIS, { year: 2027, month: 1, day: 11, hour: 12, minute: 0 })).toEqual({ ok: true, utcMs: Date.UTC(2027, 0, 11, 11, 0) })
  })

  it('refuse une heure locale inexistante (passage au printemps) et une heure ambiguë (automne)', () => {
    // 2027-03-28 02:30 n'existe pas à Paris ; 2027-10-31 02:30 est ambigu.
    expect(localVersUtc(PARIS, { year: 2027, month: 3, day: 28, hour: 2, minute: 30 })).toEqual({ ok: false, reason: 'nonexistent-local-time' })
    expect(localVersUtc(PARIS, { year: 2027, month: 10, day: 31, hour: 2, minute: 30 })).toEqual({ ok: false, reason: 'ambiguous-local-time' })
  })
})

describe('CAL-01 · plages, exceptions et capacité', () => {
  const cycleSemaine: Cycle = {
    id: 'c1',
    shifts: [{ daysOfWeek: [1, 2, 3, 4, 5], startLocal: '08:00', endLocal: '17:00' }],
  }

  it('produit une plage 08 h–17 h locale en UTC (hiver, +01:00)', () => {
    // Lundi 2027-01-11.
    const fenetres = fenetresOuvertes(PARIS, cycleSemaine, [], Date.UTC(2027, 0, 11, 0, 0), Date.UTC(2027, 0, 12, 0, 0))
    expect(fenetres).toEqual([{ startUtcMs: Date.UTC(2027, 0, 11, 7, 0), endUtcMs: Date.UTC(2027, 0, 11, 16, 0) }])
    expect(capaciteCalendaireSecondes(fenetres)).toBe(9 * 3600)
  })

  it('soustrait une maintenance chevauchante et un jour férié une seule fois', () => {
    const lundi = Date.UTC(2027, 0, 11, 0, 0)
    const exceptions = [
      { id: 'm1', kind: 'maintenance' as const, startUtcMs: Date.UTC(2027, 0, 11, 9, 0), endUtcMs: Date.UTC(2027, 0, 11, 11, 0) },
      { id: 'm2', kind: 'maintenance' as const, startUtcMs: Date.UTC(2027, 0, 11, 10, 0), endUtcMs: Date.UTC(2027, 0, 11, 12, 0) }, // chevauche m1
      { id: 'f1', kind: 'closure' as const, startUtcMs: lundi, endUtcMs: lundi + 24 * H }, // jour férié : tout le lundi
    ]
    expect(fenetresOuvertes(PARIS, cycleSemaine, [exceptions[0]!, exceptions[1]!], lundi, lundi + 24 * H)).toEqual([
      { startUtcMs: Date.UTC(2027, 0, 11, 7, 0), endUtcMs: Date.UTC(2027, 0, 11, 9, 0) },
      { startUtcMs: Date.UTC(2027, 0, 11, 12, 0), endUtcMs: Date.UTC(2027, 0, 11, 16, 0) },
    ])
    expect(fenetresOuvertes(PARIS, cycleSemaine, [exceptions[2]!], lundi, lundi + 24 * H)).toEqual([])
  })

  it('fusionne deux plages adjacentes', () => {
    expect(fusionner([
      { startUtcMs: 0, endUtcMs: 10 * min },
      { startUtcMs: 10 * min, endUtcMs: 20 * min },
    ])).toEqual([{ startUtcMs: 0, endUtcMs: 20 * min }])
    expect(soustraireExceptions([{ startUtcMs: 0, endUtcMs: 30 * min }], [{ id: 'x', kind: 'closure', startUtcMs: 10 * min, endUtcMs: 20 * min }], 0, 30 * min))
      .toEqual([{ startUtcMs: 0, endUtcMs: 10 * min }, { startUtcMs: 20 * min, endUtcMs: 30 * min }])
  })

  it('un quart de nuit traverse minuit', () => {
    const nuit: Cycle = { id: 'n', shifts: [{ daysOfWeek: [1], startLocal: '22:00', endLocal: '06:00' }] }
    const fenetres = fenetresOuvertes(PARIS, nuit, [], Date.UTC(2027, 0, 11, 0, 0), Date.UTC(2027, 0, 12, 12, 0))
    // Lundi 22 h → mardi 6 h locales = 21 h → 5 h UTC.
    expect(fenetres).toEqual([{ startUtcMs: Date.UTC(2027, 0, 11, 21, 0), endUtcMs: Date.UTC(2027, 0, 12, 5, 0) }])
  })

  it('ADM-02 · compte sept heures réelles pour la nuit du passage à l’heure d’été', () => {
    const nuit: Cycle = { id: 'n', shifts: [{ daysOfWeek: [6], startLocal: '22:00', endLocal: '06:00' }] }
    const fenetres = fenetresOuvertes(PARIS, nuit, [], Date.UTC(2027, 2, 27, 0, 0), Date.UTC(2027, 2, 28, 12, 0))
    expect(fenetres).toEqual([{ startUtcMs: Date.UTC(2027, 2, 27, 21, 0), endUtcMs: Date.UTC(2027, 2, 28, 4, 0) }])
    expect(capaciteCalendaireSecondes(fenetres)).toBe(7 * 3600)
  })

  it('une pause permise découpe une tâche interruptible, une tâche continue attend', () => {
    const ouvertes = [{ startUtcMs: 8 * H, endUtcMs: 12 * H }, { startUtcMs: 13 * H, endUtcMs: 17 * H }]
    // 5 h de charge avec pause de 12 h à 13 h : segments 08–12 et 13–14.
    expect(segmenter(5 * 3600, ouvertes, 8 * H)).toEqual([
      { startUtcMs: 8 * H, endUtcMs: 12 * H },
      { startUtcMs: 13 * H, endUtcMs: 14 * H },
    ])
    // Tâche continue de 5 h : aucune fenêtre continue de 5 h, elle attend la suivante.
    expect(segmenter(5 * 3600, [{ startUtcMs: 8 * H, endUtcMs: 12 * H }], 8 * H)).toEqual([{ startUtcMs: 8 * H, endUtcMs: 12 * H }])
  })

  it('travail consommé sur plages ouvertes, pauses exclues', () => {
    const ouvertes = [{ startUtcMs: 16 * H, endUtcMs: 17 * H }, { startUtcMs: 32 * H, endUtcMs: 33 * H }] // 16–17 h puis 8–9 h lendemain
    expect(travailConsommeSurPlages(2 * 3600, ouvertes, 16 * H, 32 * H)).toBe(3600)
    expect(travailConsommeSurPlages(2 * 3600, ouvertes, 16 * H, 33 * H)).toBe(7200)
  })
})
