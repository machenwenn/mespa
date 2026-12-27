// Le document OpenAPI couvre toutes les routes du contrat et ses exemples
// passent les schémas Zod : la documentation ne dérive pas du code.

import { describe, expect, it } from 'vitest'

import { API_VERSION, buildOpenApi, CreateSimulation, MoveOperation, ProblemDetails, SimulationApply } from '../src/index.js'

const ROUTES_ATTENDUES = [
  '/api/v1/work-orders',
  '/api/v1/work-orders/{id}/release',
  '/api/v1/sections/{id}/plan',
  '/api/v1/operations/{id}/move',
  '/api/v1/operations/{id}/locks',
  '/api/v1/locks/{id}',
  '/api/v1/simulations',
  '/api/v1/simulations/{id}',
  '/api/v1/simulations/{id}/preview',
  '/api/v1/simulations/{id}/apply',
  '/api/v1/simulations/{id}/discard',
  '/api/v1/sections/{id}/versions',
  '/api/v1/versions/{id}/restore-preview',
  '/api/v1/sections/{id}/events',
  '/api/v1/jobs/{id}',
]

describe('document OpenAPI', () => {
  it('déclare la version du contrat et toutes les routes sécurisées', () => {
    const doc = buildOpenApi()
    expect(doc.openapi).toBe('3.1.0')
    expect(API_VERSION).toBe('v1')
    for (const route of ROUTES_ATTENDUES) {
      expect(doc.paths[route], `route manquante : ${route}`).toBeDefined()
      for (const methode of Object.values(doc.paths[route]!)) {
        expect((methode as { security?: unknown[] }).security, `sécurité manquante : ${route}`).toBeDefined()
      }
    }
  })

  it('valide les exemples de commandes du contrat contre les schémas Zod', () => {
    const deplacement = MoveOperation.parse({
      schemaVersion: 1,
      startAt: '2027-01-11T09:00:00+01:00',
      lock: true,
      reason: 'Créneau confirmé avec l’atelier',
    })
    expect(deplacement.lock).toBe(true)

    const simulation = CreateSimulation.parse({
      schemaVersion: 1,
      sectionId: '33333333-3333-4333-8333-333333333333',
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 60 },
      hypotheses: [{ kind: 'breakdown', label: 'Panne M-01', detail: 'Machine indisponible 2 h' }],
    })
    expect(simulation.hypotheses).toHaveLength(1)

    const apply = SimulationApply.parse({
      schemaVersion: 1,
      workOrderIds: ['55555555-5555-4555-8555-555555555555'],
      previewToken: 'jeton-lie-aux-versions',
      reason: 'Application confirmée par l’ordonnanceur',
    })
    expect(apply.workOrderIds).toHaveLength(1)
  })

  it('refuse toute propriété inconnue dans les commandes', () => {
    expect(() =>
      MoveOperation.parse({ schemaVersion: 1, startAt: '2027-01-11T09:00:00+01:00', reason: 'x', duree: 3600 }),
    ).toThrow()
    expect(() =>
      SimulationApply.parse({
        schemaVersion: 1,
        workOrderIds: ['55555555-5555-4555-8555-555555555555'],
        previewToken: 't',
        reason: 'r',
        ressource: 'M-01',
      }),
    ).toThrow()
  })

  it('garde le schéma ProblemDetails cohérent avec le schéma Zod', () => {
    const doc = buildOpenApi()
    const schema = doc.components.schemas.ProblemDetails as { required: string[] }
    for (const champ of ['type', 'title', 'status', 'detail', 'correlationId']) {
      expect(schema.required).toContain(champ)
    }
    ProblemDetails.parse({
      type: 'about:blank',
      title: 't',
      status: 409,
      detail: 'd',
      correlationId: '22222222-2222-4222-8222-222222222222',
    })
  })
})
