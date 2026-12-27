// Versions du contrat : le schéma courant est la version 1 et toute charge utile
// porte explicitement sa version.

import { describe, expect, it } from 'vitest'

import { ProblemDetails, SCHEMA_VERSION, SchemaVersion, SimulationInput } from '../src/index.js'
import { exempleSimulationInput } from './fixtures.js'

describe('versions du contrat', () => {
  it('épingle la version de schéma à 1', () => {
    expect(SCHEMA_VERSION).toBe(1)
    expect(SchemaVersion.parse(1)).toBe(1)
    expect(() => SchemaVersion.parse(2)).toThrow()
  })

  it('valide une photographie portant schemaVersion 1', () => {
    const entree = SimulationInput.parse(exempleSimulationInput())
    expect(entree.schemaVersion).toBe(1)
  })

  it('refuse une photographie sans version', () => {
    const { schemaVersion, ...sansVersion } = exempleSimulationInput()
    void schemaVersion
    expect(() => SimulationInput.parse(sansVersion)).toThrow()
  })

  it('accepte un problème d’erreur avec le statut 412 prévu au contrat', () => {
    const probleme = ProblemDetails.parse({
      type: 'about:blank',
      title: 'Version périmée',
      status: 412,
      detail: 'La version fournie ne correspond plus au plan courant.',
      correlationId: '22222222-2222-4222-8222-222222222222',
    })
    expect(probleme.status).toBe(412)
  })
})
