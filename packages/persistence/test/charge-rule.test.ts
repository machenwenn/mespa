import { describe, expect, it } from 'vitest'

import { VERSION_REGLE_CHARGE } from '@mespa/domain'

import { controlerRegleChargeSimulation } from '../src/engagement.js'
import { ErreurCommandePlanning } from '../src/planning.js'

describe('CHG-02 · reprise des simulations selon la règle de charge', () => {
  it('accepte la règle courante', () => {
    expect(() => controlerRegleChargeSimulation({ snapshotVersion: 2, engine: { chargeRule: VERSION_REGLE_CHARGE } })).not.toThrow()
  })

  it('refuse une ancienne règle avec demande de recalcul', () => {
    try {
      controlerRegleChargeSimulation({ engine: { chargeRule: 'CHG-01' } })
      throw new Error('ancienne règle acceptée')
    } catch (erreur) {
      expect(erreur).toBeInstanceOf(ErreurCommandePlanning)
      expect((erreur as ErreurCommandePlanning).code).toBe('VERSION_STALE')
      expect((erreur as Error).message).toContain('recalcul explicite')
    }
  })

  it('refuse une ancienne photographie sans version sans la rendre illisible', () => {
    expect(() => controlerRegleChargeSimulation({ engine: { solver: 'cpsat' } })).toThrowError(
      expect.objectContaining({ code: 'VERSION_STALE' }),
    )
  })
})
