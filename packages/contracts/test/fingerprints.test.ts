import { describe, expect, it } from 'vitest'

import {
  CreateSimulation,
  IsoTimestamp,
  SimulationApply,
  SimulationInput,
  empreinteMetierSimulation,
  empreinteParametresSimulation,
  lireSimulationInput,
  normaliserSimulationInput,
  validerCoherenceSimulationInput,
  validerSimulationInputCourante,
} from '../src/index.js'
import { exempleSimulationInput } from './fixtures.js'

describe('SNP-02 · canonicalisation et empreintes', () => {
  it('sépare les données métier, les paramètres et les métadonnées volatiles', () => {
    const initial = { ...exempleSimulationInput(), snapshotVersion: 2 as const }
    const volatile = {
      ...structuredClone(initial),
      inputId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      correlationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      scenarioDiff: { baseBusinessFingerprint: '0'.repeat(64), changes: [] },
    }
    expect(empreinteMetierSimulation(volatile)).toBe(empreinteMetierSimulation(initial))

    const parametres = structuredClone(volatile)
    parametres.parameters.seed = 43
    expect(empreinteMetierSimulation(parametres)).toBe(empreinteMetierSimulation(initial))
    expect(empreinteParametresSimulation(parametres)).not.toBe(empreinteParametresSimulation(initial))

    const desordonne = structuredClone(initial)
    desordonne.operations.reverse()
    desordonne.workOrders.reverse()
    desordonne.resources.reverse()
    expect(empreinteMetierSimulation(desordonne)).toBe(empreinteMetierSimulation(initial))

    const priorites = structuredClone(initial)
    priorites.sections[0]!.priorities.reverse()
    expect(empreinteMetierSimulation(priorites)).not.toBe(empreinteMetierSimulation(initial))

    const variante = structuredClone(initial)
    variante.parameters.hypotheses = [{
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      kind: 'urgency',
      label: 'Urgence de scénario',
      detail: 'Variante sans mutation du référentiel',
      workOrderId: variante.workOrders[0]!.id,
      weight: 5,
    }]
    expect(empreinteMetierSimulation(variante)).toBe(empreinteMetierSimulation(initial))
    expect(empreinteParametresSimulation(variante)).not.toBe(empreinteParametresSimulation(initial))

    const avecUndefined = structuredClone(initial)
    const hypotheses: unknown[] = avecUndefined.parameters.hypotheses
    hypotheses.push(undefined)
    expect(normaliserSimulationInput(avecUndefined).parameters.hypotheses).toEqual([null])
  })

  it('consolide un prédécesseur v1 mais refuse son application par défaut', () => {
    const ancien = exempleSimulationInput()
    ancien.snapshotVersion = 1
    ancien.operations[0]!.predecessorId = '66666666-6666-4666-8666-666666666666'
    ancien.operations[0]!.predecessors = []
    ancien.operations[0]!.minDelaySeconds = 12
    const lu = lireSimulationInput(ancien)
    expect(lu.operations[0]!.predecessors).toEqual([{
      operationId: '66666666-6666-4666-8666-666666666666',
      minDelaySeconds: 12,
      maxDelaySeconds: undefined,
      completedAt: undefined,
    }])
    expect(() => validerSimulationInputCourante(lu)).toThrowError(expect.objectContaining({
      code: 'snapshot-version-stale',
    }))

    const avecDates = exempleSimulationInput()
    const predecesseur = {
      ...avecDates.operations[0]!,
      completedAt: '2027-01-11T07:00:00+01:00',
    }
    const successeur = {
      ...avecDates.operations[0]!,
      id: 'abcdefab-cdef-4abc-8def-abcdefabcdef',
      predecessorId: predecesseur.id,
      predecessors: [],
      minDelaySeconds: 12,
      completedAt: '2027-01-11T07:30:00+01:00',
    }
    avecDates.operations = [predecesseur, successeur]
    const consolide = lireSimulationInput(avecDates)
    expect(consolide.operations[1]!.predecessors[0]).toMatchObject({
      operationId: predecesseur.id,
      completedAt: predecesseur.completedAt,
    })
    expect(consolide.operations[1]!.predecessorId).toBeUndefined()
    expect(consolide.operations[1]!.minDelaySeconds).toBe(0)
  })

  it('refuse les propriétés inconnues, dates impossibles et fuseaux inconnus', () => {
    const inconnue = exempleSimulationInput() as SimulationInput & { operations: { clientDuration?: number }[] }
    inconnue.operations[0]!.clientDuration = 1
    expect(() => SimulationInput.parse(inconnue)).toThrow()
    expect(() => IsoTimestamp.parse('2027-02-30T08:00:00Z')).toThrow()
    expect(() => SimulationInput.parse({ ...exempleSimulationInput(), timezone: 'Mars/Olympus' })).toThrow()

    const commande = {
      schemaVersion: 1,
      sectionId: '33333333-3333-4333-8333-333333333333',
      horizonSeconds: 3600,
      profileId: '44444444-4444-4444-8444-444444444444',
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 30 },
      hypotheses: [{
        kind: 'breakdown',
        label: 'Panne',
        detail: 'Date impossible',
        resourceId: '99999999-9999-4999-8999-999999999999',
        startAt: '2027-02-30T08:00:00Z',
        endAt: '2027-03-01T08:00:00Z',
      }],
    }
    expect(() => CreateSimulation.parse(commande)).toThrow()
    expect(() => CreateSimulation.parse({ ...commande, hypotheses: [], payload: {} })).toThrow()
    expect(() => CreateSimulation.parse({ ...commande, hypotheses: [], segmentsProposes: [] })).toThrow()

    const application = {
      schemaVersion: 1,
      workOrderIds: [commande.sectionId, commande.sectionId],
      previewToken: 'jeton',
      reason: 'Confirmation',
    }
    expect(() => SimulationApply.parse(application)).toThrow()
    expect(() => SimulationApply.parse({
      ...application,
      workOrderIds: Array.from({ length: 1001 }, () => crypto.randomUUID()),
    })).toThrow()
  })

  it('distingue un besoin externe nul et valide les phases positives sans les inventer', () => {
    const entree = exempleSimulationInput()
    const poolId = entree.workforcePools[0]!.id
    entree.externalCommitments = [{
      sectionId: entree.sections[0]!.id,
      operationId: 'abcdefab-cdef-4abc-8def-abcdefabcdef',
      orderId: entree.workOrders[0]!.id,
      slotId: entree.resources[0]!.slots[0]!.id,
      poolIds: [poolId],
      startAt: '2027-01-11T08:00:00+01:00',
      endAt: '2027-01-11T09:00:00+01:00',
      setupSeconds: 0,
      workforceNeeds: [{ poolId, setup: 0, startup: 0, run: 0 }],
    }]
    expect(() => validerCoherenceSimulationInput(entree)).not.toThrow()

    entree.externalCommitments[0]!.workforceNeeds![0]!.run = 1
    expect(() => validerCoherenceSimulationInput(entree)).toThrow('répartition de phases absente')
    entree.externalCommitments[0]!.phases = { setup: 0, startup: 0, run: 1, unallocated: 0 }
    expect(() => validerCoherenceSimulationInput(entree)).toThrow('répartition de phases incohérente')
    entree.externalCommitments[0]!.phases = { setup: 0, startup: 0, run: 3600, unallocated: 0 }
    expect(() => validerCoherenceSimulationInput(entree)).not.toThrow()
  })
})
