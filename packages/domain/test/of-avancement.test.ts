// OF-01 : références externes, états et libération. PRO-01 : avancement démarré à 16 h
// avec fermeture de 17 h à 8 h : à 8 h il reste une heure.

import { describe, expect, it } from 'vitest'

import { grapheAcyclique, liberer, memeReferenceActive, reutilisationAutorisee, transitionAutorisee, type ReferenceExterne } from '../src/of.js'
import {
  calculerChargesOperations,
  DELAI_SOUS_TRAITANCE_SECONDES,
  resteAFaire,
  type CalculChargesInput,
} from '../src/avancement.js'
import { segmenter } from '../src/calendrier.js'
import { calculerChargeDetaillee, ErreurCharge } from '../src/charge.js'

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
  const chargeInput = { quantity: 10, quantityReference: 10, rawTimeSeconds: 7200, setupSeconds: 0, startupSeconds: 0, efficiencyRatio: 1 }
  const ctx = {
    chargeTotaleSecondes: 7200,
    chargeInput,
    detailCharge: calculerChargeDetaillee(chargeInput),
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

  it('le reste validé de 900 s prévaut, puis la quantité restante exclut les phases réalisées', () => {
    expect(resteAFaire(ctx, { quantiteConforme: 0, resteAFaireValide: 900, horodatageUtcMs: 32 * H }).secondes).toBe(900)
    const avecPhases = { ...ctx, phasesRealisees: ['setup'], quantiteDejaRealisee: 5 }
    expect(resteAFaire(avecPhases, { quantiteConforme: 5, horodatageUtcMs: 32 * H })).toEqual({
      secondes: 3600,
      origine: 'quantite-restante',
    })
    expect(resteAFaire(avecPhases, { quantiteConforme: 5, resteAFaireValide: 900, horodatageUtcMs: 32 * H }).secondes).toBe(900)
  })

  it('le délai externe de sous-traitance vaut 3 600 s par défaut', () => {
    expect(DELAI_SOUS_TRAITANCE_SECONDES).toBe(3600)
  })
})

function entreeCharge(): CalculChargesInput {
  return {
    workOrders: [{ id: 'OF-1', quantity: 100, unit: 'piece' }],
    operations: [{
      id: 'OP-1',
      orderId: 'OF-1',
      quantityReference: 10,
      quantityReferenceUnit: 'piece',
      rawTimeSeconds: 3600,
      setupSeconds: 0,
      startupSeconds: 0,
      efficiencyRatio: 1,
      started: false,
    }],
    referenceDateUtcMs: 32 * 3_600_000,
  }
}

function codeErreurCharges(input: CalculChargesInput): string {
  try {
    calculerChargesOperations(input)
  } catch (erreur) {
    if (erreur instanceof ErreurCharge) return erreur.code
    throw erreur
  }
  throw new Error('entrée de charge invalide acceptée')
}

describe('CHG-02 · indexation et reste à faire des opérations', () => {
  const H = 3_600_000

  it('rejette les doublons et les opérations sans OF source', () => {
    const doublon = entreeCharge()
    doublon.workOrders.push({ ...doublon.workOrders[0]! })
    expect(codeErreurCharges(doublon)).toBe('duplicate-work-order')

    const orpheline = entreeCharge()
    orpheline.operations[0]!.orderId = 'OF-ABSENT'
    expect(codeErreurCharges(orpheline)).toBe('work-order-not-found')

    const operationDupliquee = entreeCharge()
    operationDupliquee.operations.push({ ...operationDupliquee.operations[0]! })
    expect(codeErreurCharges(operationDupliquee)).toBe('duplicate-operation')
  })

  it('conserve 21 600 s pour 60 pièces restantes après déduction des phases initiales et découpage', () => {
    const input = entreeCharge()
    input.operations[0] = {
      ...input.operations[0]!,
      setupSeconds: 1800,
      startupSeconds: 600,
      started: true,
      progress: { conformingQuantity: 40, completedPhases: ['setup', 'startup'] },
    }
    const result = calculerChargesOperations(input)[0]!
    expect(result).toMatchObject({
      totalSeconds: 38_400,
      remainingSeconds: 21_600,
      origin: 'quantite-restante',
      setupSeconds: 1800,
      startupSeconds: 600,
      runSeconds: 36_000,
    })
    const segments = segmenter(result.remainingSeconds, [
      { startUtcMs: 0, endUtcMs: 2 * H },
      { startUtcMs: 4 * H, endUtcMs: 8 * H },
    ], 0)
    expect(segments).toHaveLength(2)
    expect(segments.reduce((somme, segment) => somme + (segment.endUtcMs - segment.startUtcMs) / 1000, 0)).toBe(21_600)
  })

  it('utilise les plages réellement ouvertes puis donne priorité au reste validé horodaté', () => {
    const input = entreeCharge()
    input.workOrders[0]!.quantity = 10
    input.operations[0] = {
      ...input.operations[0]!,
      rawTimeSeconds: 7200,
      started: true,
      progress: {
        workStartedAtUtcMs: 16 * H,
        openWindows: [
          { startUtcMs: 16 * H, endUtcMs: 17 * H },
          { startUtcMs: 16 * H, endUtcMs: 17 * H },
          { startUtcMs: 32 * H, endUtcMs: 41 * H },
        ],
      },
    }
    expect(calculerChargesOperations(input)[0]).toMatchObject({ remainingSeconds: 3600, origin: 'travail-consomme' })

    input.operations[0]!.progress = {
      ...input.operations[0]!.progress,
      conformingQuantity: 5,
      completedPhases: ['setup'],
      validatedRemainingSeconds: 900,
      validatedAtUtcMs: 32 * H,
    }
    expect(calculerChargesOperations(input)[0]).toMatchObject({ remainingSeconds: 900, origin: 'reste-valide' })
  })

  it('écarte un reste nul confirmé mais conserve une réservation occupée incertaine', () => {
    const input = entreeCharge()
    input.operations[0] = {
      ...input.operations[0]!,
      started: true,
      progress: { validatedRemainingSeconds: 0, validatedAtUtcMs: 32 * H, occupied: true, occupancyCertain: true },
    }
    expect(calculerChargesOperations(input)[0]).toMatchObject({ remainingSeconds: 0, origin: 'reste-valide' })

    input.operations[0]!.progress!.occupancyCertain = false
    expect(calculerChargesOperations(input)[0]).toMatchObject({
      remainingSeconds: 36_000,
      origin: 'reservation-incertaine',
      reservationConservee: true,
    })
  })

  it('refuse une référence zéro', () => {
    const input = entreeCharge()
    input.operations[0]!.quantityReference = 0
    expect(codeErreurCharges(input)).toBe('quantity-reference-not-positive')
  })

  it('refuse une efficience manquante', () => {
    const input = entreeCharge()
    delete (input.operations[0] as Partial<CalculChargesInput['operations'][number]>).efficiencyRatio
    expect(codeErreurCharges(input)).toBe('efficiency-required')
  })

  it('refuse une unité incohérente sans conversion autorisée', () => {
    const input = entreeCharge()
    input.operations[0]!.quantityReferenceUnit = 'kg'
    expect(codeErreurCharges(input)).toBe('unit-mismatch')
  })

  it('refuse un avancement supérieur au lot', () => {
    const input = entreeCharge()
    input.operations[0] = {
      ...input.operations[0]!,
      started: true,
      progress: { conformingQuantity: 101 },
    }
    expect(codeErreurCharges(input)).toBe('progress-exceeds-quantity')
  })

  it('refuse un UUID source absent et un reste validé sans horodatage', () => {
    const sansUuid = entreeCharge()
    sansUuid.operations[0]!.orderId = ''
    expect(codeErreurCharges(sansUuid)).toBe('work-order-not-found')

    const sansHorodatage = entreeCharge()
    sansHorodatage.operations[0] = {
      ...sansHorodatage.operations[0]!,
      started: true,
      progress: { validatedRemainingSeconds: 900 },
    }
    expect(codeErreurCharges(sansHorodatage)).toBe('remaining-validation-required')
  })
})
