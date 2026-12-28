import { describe, expect, it } from 'vitest'

import {
  DEFAULT_OBJECTIVE_LEVELS,
  DEFAULT_PRIORITY_CRITERIA,
  initialSchedulingProfile,
  SchedulingProfileDefinition,
} from '../src/index.js'

describe('PRI-02 · contrat de publication des profils', () => {
  it('accepte le profil initial explicite et un critère métier désactivé', () => {
    const initial = initialSchedulingProfile('PROFIL-INITIAL')
    expect(SchedulingProfileDefinition.parse(initial)).toEqual(initial)
    const disabled = structuredClone(initial)
    disabled.priorities[2]!.enabled = false
    expect(SchedulingProfileDefinition.parse(disabled).priorities[2]?.enabled).toBe(false)
  })

  it('refuse les doublons, poids non entiers ou non bornés et protections modifiées', () => {
    const duplicate = initialSchedulingProfile('DUPLICAT')
    duplicate.priorities[1] = { ...duplicate.priorities[0]! }
    expect(() => SchedulingProfileDefinition.parse(duplicate)).toThrow()

    const fractional = initialSchedulingProfile('FRACTION')
    fractional.priorities[2]!.weight = 1.5
    expect(() => SchedulingProfileDefinition.parse(fractional)).toThrow()

    const excessive = initialSchedulingProfile('EXCES')
    excessive.priorities[2]!.weight = 101
    expect(() => SchedulingProfileDefinition.parse(excessive)).toThrow()

    const protection = initialSchedulingProfile('PROTECTION')
    protection.priorities[0]!.enabled = false
    expect(() => SchedulingProfileDefinition.parse(protection)).toThrow()
  })

  it('refuse des bornes égales et tout nouvel ordre des objectifs', () => {
    const zones = initialSchedulingProfile('ZONES')
    zones.zones.limitedUntilSeconds = zones.zones.frozenUntilSeconds
    expect(() => SchedulingProfileDefinition.parse(zones)).toThrow()

    const objective = initialSchedulingProfile('OBJECTIF')
    objective.objective.levels = [objective.objective.levels[1]!, objective.objective.levels[0]!, ...objective.objective.levels.slice(2)]
    expect(() => SchedulingProfileDefinition.parse(objective)).toThrow()

    const weight = initialSchedulingProfile('POIDS')
    weight.objective.levels[0]!.weight = 1001
    expect(() => SchedulingProfileDefinition.parse(weight)).toThrow()
  })

  it('conserve les constantes initiales sous forme de valeurs explicites', () => {
    expect(DEFAULT_PRIORITY_CRITERIA.map(criterion => criterion.rank)).toEqual([1, 2, 3, 4, 5, 6])
    expect(DEFAULT_OBJECTIVE_LEVELS.map(level => level.name)).toEqual([
      'incompleteOrders',
      'weightedTardiness',
      'limitedMoves',
      'setupCost',
      'makespan',
    ])
  })
})
