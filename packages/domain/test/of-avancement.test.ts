// OF-01 : références externes, états et libération. PRO-01 : avancement démarré à 16 h
// avec fermeture de 17 h à 8 h : à 8 h il reste une heure.

import { describe, expect, it } from 'vitest'

import { grapheAcyclique, liberer, memeReferenceActive, reutilisationAutorisee, transitionAutorisee, type ReferenceExterne } from '../src/of.js'
import { DELAI_SOUS_TRAITANCE_SECONDES, resteAFaire } from '../src/avancement.js'

const ref = (n: string): ReferenceExterne => ({ source: 'ERP-FICTIF', number: n, observedAtUtcMs: Date.UTC(2027, 0, 10) })

describe('OF-01 · références externes et états', () => {
  it('deux références actives identiques sont un doublon, même sans séquence', () => {
    expect(memeReferenceActive(ref('OF-1'), { ...ref('OF-1') }, 'site-1', 'site-1', 'site-1')).toBe(true)
    expect(memeReferenceActive(ref('OF-1'), { ...ref('OF-1'), sequence: '2' }, 'site-1', 'site-1', 'site-1')).toBe(false)
    expect(memeReferenceActive(ref('OF-1'), ref('OF-2'), 'site-1', 'site-1', 'site-1')).toBe(false)
  })

  it('un numéro est réutilisable après clôture, pas avant', () => {
    expect(reutilisationAutorisee({ etat: 'CLOSED', siteId: 'site-1' }, 'site-1')).toBe(true)
    expect(reutilisationAutorisee({ etat: 'ARCHIVED', siteId: 'site-1' }, 'site-1')).toBe(true)
    expect(reutilisationAutorisee({ etat: 'IN_PROGRESS', siteId: 'site-1' }, 'site-1')).toBe(false)
    expect(reutilisationAutorisee({ etat: 'IN_PROGRESS', siteId: 'site-1' }, 'site-2')).toBe(true)
  })

  it('les transitions illégales sont refusées', () => {
    expect(transitionAutorisee('DRAFT', 'RELEASED')).toBe(true)
    expect(transitionAutorisee('RELEASED', 'IN_PROGRESS')).toBe(true)
    expect(transitionAutorisee('IN_PROGRESS', 'COMPLETED')).toBe(true)
    expect(transitionAutorisee('COMPLETED', 'CLOSED')).toBe(true)
    expect(transitionAutorisee('CLOSED', 'ARCHIVED')).toBe(true)
    expect(transitionAutorisee('DRAFT', 'COMPLETED')).toBe(false)
    expect(transitionAutorisee('CLOSED', 'RELEASED')).toBe(false)
    expect(transitionAutorisee('ARCHIVED', 'DRAFT')).toBe(false)
  })

  it('la libération fige la gamme et refuse un graphe cyclique', () => {
    const ok = liberer({ etat: 'DRAFT', ref: ref('OF-1') }, {
      gammeRevision: 'G-1', gammeVersion: 3, grapheOperations: ['op-1', 'op-2'], quantite: 20, unite: 'piece', versionCalcul: '1',
    })
    expect(ok.ok).toBe(true)
    expect(liberer({ etat: 'COMPLETED' }, { gammeRevision: 'G', gammeVersion: 1, grapheOperations: ['op-1'], quantite: 1, unite: 'u', versionCalcul: '1' }).ok).toBe(false)

    const preds = new Map([['a', 'b'], ['b', 'a']])
    expect(grapheAcyclique(preds)).toBe(false)
    expect(grapheAcyclique(new Map([['a', 'b'], ['b', null], ['c', 'a']]))).toBe(true)
  })
})

describe('PRO-01 · avancement', () => {
  const H = 3_600_000
  // Travail démarré à 16 h, fermeture de 17 h à 8 h (lendemain), charge 2 h.
  const ctx = {
    chargeTotaleSecondes: 2 * 3600,
    quantiteCommande: 10,
    quantiteDejaRealisee: 0,
    phasesRealisees: [] as string[],
    plagesOuvertes: [{ startUtcMs: 16 * H, endUtcMs: 17 * H }, { startUtcMs: 32 * H, endUtcMs: 41 * H }],
    debutTravailUtcMs: 16 * H,
  }

  it('à 8 h il reste une heure (travail consommé sur plages ouvertes)', () => {
    const r = resteAFaire(ctx, { quantiteConforme: 0, horodatageUtcMs: 32 * H })
    expect(r).toEqual({ secondes: 3600, origine: 'travail-consomme' })
  })

  it('le reste à faire validé a priorité, puis la quantité restante', () => {
    expect(resteAFaire(ctx, { quantiteConforme: 0, resteAFaireValide: 1800, horodatageUtcMs: 32 * H }).secondes).toBe(1800)
    const avecPhases = { ...ctx, phasesRealisees: ['run'], quantiteDejaRealisee: 5 }
    expect(resteAFaire(avecPhases, { quantiteConforme: 5, horodatageUtcMs: 32 * H }).origine).toBe('quantite-restante')
  })

  it('le délai externe de sous-traitance vaut 3 600 s par défaut', () => {
    expect(DELAI_SOUS_TRAITANCE_SECONDES).toBe(3600)
  })
})
