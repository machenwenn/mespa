// Le document OpenAPI couvre toutes les routes du contrat et ses exemples
// passent les schémas Zod : la documentation ne dérive pas du code.

import { describe, expect, it } from 'vitest'

import { API_VERSION, buildOpenApi, CreateSimulation, MoveOperation, ProblemDetails, SimulationApply } from '../src/index.js'

const ROUTES_ATTENDUES = [
  '/api/v1/auth/csrf',
  '/api/v1/auth/bootstrap',
  '/api/v1/auth/login',
  '/api/v1/auth/mfa',
  '/api/v1/auth/logout',
  '/api/v1/administration/commands',
  '/api/v1/administration/calendar-preview',
  '/api/v1/administration/release-preview',
  '/api/v1/work-orders',
  '/api/v1/work-orders/{id}/release',
  '/api/v1/sections/{id}/plan',
  '/api/v1/operations/{id}/move',
  '/api/v1/operations/{id}/assign',
  '/api/v1/operations/{id}/locks',
  '/api/v1/locks/{id}',
  '/api/v1/simulations',
  '/api/v1/sections/{id}/scenarios',
  '/api/v1/sections/{id}/scenario-options',
  '/api/v1/simulations/{id}',
  '/api/v1/simulations/{id}/preview',
  '/api/v1/simulations/{id}/apply',
  '/api/v1/simulations/{id}/discard',
  '/api/v1/sections/{id}/versions',
  '/api/v1/sections/{id}/compare',
  '/api/v1/versions/{id}/restore-preview',
  '/api/v1/versions/{id}/restore',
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
      horizonSeconds: 3600,
      profileId: '44444444-4444-4444-8444-444444444444',
      parameters: { seed: 42, threads: 1, timeBudgetSeconds: 60 },
      hypotheses: [{
        kind: 'breakdown',
        label: 'Panne M-01',
        detail: 'Machine indisponible 2 h',
        resourceId: '99999999-9999-4999-8999-999999999999',
        startAt: '2027-01-11T08:00:00+01:00',
        endAt: '2027-01-11T10:00:00+01:00',
      }],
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

  it('documente le corps serveur strict et les trois hypothèses typées', () => {
    const doc = buildOpenApi()
    const creation = doc.components.schemas.CreateSimulation as {
      additionalProperties: boolean
      required: string[]
      properties: Record<string, unknown>
    }
    expect(creation.additionalProperties).toBe(false)
    expect(creation.required).toEqual(expect.arrayContaining(['sectionId', 'horizonSeconds', 'profileId', 'parameters']))
    expect(creation.properties).not.toHaveProperty('payload')
    expect(creation.properties).not.toHaveProperty('segmentsProposes')
    expect(creation.properties).not.toHaveProperty('fingerprint')
    const hypotheses = creation.properties.hypotheses as { items: { oneOf: unknown[] } }
    expect(hypotheses.items.oneOf).toHaveLength(3)
    const preview = doc.components.schemas.SimulationPreview as {
      additionalProperties: boolean
      properties: Record<string, unknown>
    }
    expect(preview.additionalProperties).toBe(false)
    expect(preview.properties).not.toHaveProperty('segmentsProposes')
  })

  it('documente les 19 commandes strictes et les durées explicitement requises', () => {
    const doc = buildOpenApi()
    const admin = doc.components.schemas.AdminCommand as { oneOf: unknown[] }
    expect(admin.oneOf).toHaveLength(19)
    const step = doc.components.schemas.RoutingStepInput as {
      required: string[]
      properties: Record<string, { default?: unknown }>
    }
    expect(step.required).toEqual(expect.arrayContaining(['setupSeconds', 'startupSeconds', 'slotIds']))
    expect(step.properties.setupSeconds).not.toHaveProperty('default')
    expect(step.properties.startupSeconds).not.toHaveProperty('default')
    expect(step.properties).toHaveProperty('groupIds')
    expect(doc.components.securitySchemes).toHaveProperty('csrfHeader')
    expect(doc.components.securitySchemes).toHaveProperty('mfaPendingCookie')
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
