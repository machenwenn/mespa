// Document OpenAPI 3.1 du contrat REST `/api/v1` (docs/specs/api.md).
// Les schémas de corps sont maintenus à la main ici et validés contre les schémas Zod
// par les tests : toute divergence fait échouer la suite contracts.

import { VERIFICATION_CODES } from './verification.js'

export const API_VERSION = 'v1'

export interface OpenApiDocument {
  openapi: string
  info: { title: string; version: string; description: string }
  paths: Record<string, unknown>
  components: { schemas: Record<string, unknown>; securitySchemes?: Record<string, unknown> }
}

const problemRef = '#/components/schemas/ProblemDetails'
const security = [{ sessionCookie: [] }]

function jsonRef(name: string): { content: Record<string, { schema: unknown }> } {
  return { content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}` } } } }
}

function problemResponses(...status: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const s of status) out[s] = { description: 'Erreur métier', ...{ content: { 'application/problem+json': { schema: { $ref: problemRef } } } } }
  return out
}

export function buildOpenApi(): OpenApiDocument {
  return {
    openapi: '3.1.0',
    info: {
      title: 'MESPA API',
      version: '0.1.0',
      description:
        'Contrat REST du premier jalon MESPA. UUID, horodatages ISO 8601 avec décalage, durées entières en secondes. Le périmètre envoyé par le client n’est jamais pris pour acquis.',
    },
    paths: {
      '/api/v1/work-orders': {
        post: {
          summary: 'Créer un ordre de fabrication',
          security,
          requestBody: jsonRef('CreateWorkOrder'),
          responses: { 201: { description: 'OF créé' }, ...problemResponses('401', '403', '422', '409') },
        },
      },
      '/api/v1/work-orders/{id}/release': {
        post: {
          summary: 'Libérer un OF et figer sa gamme',
          security,
          requestBody: jsonRef('ReleaseWorkOrder'),
          responses: { 200: { description: 'OF libéré' }, ...problemResponses('401', '403', '404', '409', '412', '422') },
        },
      },
      '/api/v1/sections/{id}/plan': {
        get: {
          summary: 'Projection fenêtrée du plan avec ETag et curseur',
          security,
          parameters: [
            { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'cursor', in: 'query', schema: { type: 'string' } },
          ],
          responses: { 200: { description: 'Projection', ...jsonRef('PlanProjection') }, ...problemResponses('401', '403', '404') },
        },
      },
      '/api/v1/operations/{id}/move': {
        post: {
          summary: 'Translation temporelle stricte de l’opération entière',
          security,
          parameters: [
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonRef('MoveOperation'),
          responses: { 200: { description: 'Déplacement appliqué', ...jsonRef('MoveResult') }, ...problemResponses('401', '403', '404', '409', '412', '422') },
        },
      },
      '/api/v1/operations/{id}/locks': {
        post: {
          summary: 'Poser un verrou sur une opération',
          security,
          requestBody: jsonRef('CreateLock'),
          responses: { 201: { description: 'Verrou posé' }, ...problemResponses('401', '403', '404', '409', '422') },
        },
      },
      '/api/v1/locks/{id}': {
        delete: {
          summary: 'Retirer un verrou selon la portée et le motif',
          security,
          responses: { 204: { description: 'Verrou retiré' }, ...problemResponses('401', '403', '404') },
        },
      },
      '/api/v1/simulations': {
        post: {
          summary: 'Lancer une simulation (202 + URL de suivi)',
          security,
          requestBody: jsonRef('CreateSimulation'),
          parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { 202: { description: 'Simulation acceptée', ...jsonRef('SimulationAccepted') }, ...problemResponses('401', '403', '404', '409', '412', '422', '428') },
        },
      },
      '/api/v1/simulations/{id}': {
        get: {
          summary: 'Résultat, indicateurs, statuts et explications d’une simulation',
          security,
          responses: { 200: { description: 'Simulation', ...jsonRef('SimulationView') }, ...problemResponses('401', '403', '404') },
        },
      },
      '/api/v1/simulations/{id}/preview': {
        post: {
          summary: 'Recomposer le plan pour les OF sélectionnés',
          security,
          requestBody: jsonRef('SimulationPreview'),
          responses: { 200: { description: 'Diff, indicateurs et jeton liés au résultat exact', ...jsonRef('SimulationPreviewResponse') }, ...problemResponses('401', '403', '404', '409', '422') },
        },
      },
      '/api/v1/simulations/{id}/apply': {
        post: {
          summary: 'Confirmer exactement la sélection prévisualisée',
          security,
          parameters: [
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonRef('SimulationApply'),
          responses: { 200: { description: 'Application confirmée et reçu idempotent', ...jsonRef('SimulationApplyResponse') }, ...problemResponses('401', '403', '404', '409', '412', '422', '428') },
        },
      },
      '/api/v1/simulations/{id}/discard': {
        post: {
          summary: 'Abandonner une simulation (audit)',
          security,
          responses: { 200: { description: 'Simulation abandonnée, jetons invalidés et audit' }, ...problemResponses('401', '403', '404', '409') },
        },
      },
      '/api/v1/sections/{id}/profiles': {
        get: {
          summary: 'Lister les versions immuables des profils de la section',
          security,
          responses: { 200: { description: 'Profils autorisés', ...jsonRef('ProfileListResponse') }, ...problemResponses('401', '403', '404') },
        },
        post: {
          summary: 'Publier une nouvelle version conditionnelle de profil',
          security,
          parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: jsonRef('PublishProfile'),
          responses: { 201: { description: 'Profil publié', ...jsonRef('PublishProfileResponse') }, ...problemResponses('401', '403', '404', '409', '412', '422', '428') },
        },
      },
      '/api/v1/sections/{id}/profiles/preview': {
        post: {
          summary: 'Comparer le classement de deux OF avec un profil persisté ou candidat',
          security,
          requestBody: jsonRef('PreviewProfile'),
          responses: { 200: { description: 'Aperçu chiffré sans mutation', ...jsonRef('ProfilePreviewResponse') }, ...problemResponses('401', '403', '404', '422') },
        },
      },
      '/api/v1/sections/{id}/versions': {
        get: {
          summary: 'Versions du plan et différences autorisées',
          security,
          responses: { 200: { description: 'Historique', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/VersionSummary' } } } } }, ...problemResponses('401', '403', '404') },
        },
      },
      '/api/v1/versions/{id}/restore-preview': {
        post: {
          summary: 'Créer une proposition de restauration soumise à validation',
          security,
          requestBody: jsonRef('RestorePreview'),
          responses: { 202: { description: 'Proposition créée', ...jsonRef('RestorePreviewResponse') }, ...problemResponses('401', '403', '404', '409', '422') },
        },
      },
      '/api/v1/versions/{id}/restore': {
        post: {
          summary: 'Confirmer une restauration prévisualisée ; ancienne commande directe dépréciée',
          security,
          parameters: [
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonRef('RestoreApply'),
          responses: { 200: { description: 'Nouvelle version restaurée', ...jsonRef('RestoreApplyResponse') }, ...problemResponses('401', '403', '404', '409', '412', '422', '428') },
        },
      },
      '/api/v1/sections/{id}/events': {
        get: {
          summary: 'Flux SSE authentifié (plan.committed, lock.changed, simulation.stale, job.progress, job.finished)',
          security,
          parameters: [{ name: 'Last-Event-ID', in: 'header', schema: { type: 'string' } }],
          responses: { 200: { description: 'Flux text/event-stream' }, ...problemResponses('401', '403') },
        },
      },
      '/api/v1/jobs/{id}': {
        get: {
          summary: 'Progression et état d’un job de calcul',
          security,
          responses: { 200: { description: 'Job', ...jsonRef('JobView') }, ...problemResponses('401', '403', '404') },
        },
      },
    },
    components: {
      schemas: {
        ProblemDetails: {
          type: 'object',
          required: ['type', 'title', 'status', 'detail', 'correlationId'],
          properties: {
            type: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'integer' },
            detail: { type: 'string' },
            instance: { type: 'string' },
            correlationId: { type: 'string', format: 'uuid' },
            params: { type: 'object', additionalProperties: true },
          },
        },
        CreateWorkOrder: { type: 'object' },
        ReleaseWorkOrder: { type: 'object' },
        MoveOperation: { type: 'object' },
        CreateLock: { type: 'object' },
        CreateSimulation: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'sectionId', 'horizonSeconds', 'profileId', 'parameters'],
          properties: {
            schemaVersion: { const: 1 },
            sectionId: { type: 'string', format: 'uuid' },
            horizonSeconds: { type: 'integer', minimum: 60, maximum: 90 * 24 * 3600 },
            workOrderIds: { type: 'array', maxItems: 1000, uniqueItems: true, items: { type: 'string', format: 'uuid' } },
            profileId: { type: 'string', format: 'uuid' },
            label: { type: 'string', maxLength: 200, default: '' },
            parameters: {
              type: 'object',
              additionalProperties: false,
              required: ['seed', 'timeBudgetSeconds'],
              properties: {
                seed: { type: 'integer', minimum: 0, maximum: 2_147_483_647 },
                threads: { type: 'integer', minimum: 1, maximum: 64, default: 1 },
                timeBudgetSeconds: { type: 'integer', minimum: 1, maximum: 3600 },
                deterministicTimeBudget: { type: 'number', exclusiveMinimum: 0, maximum: 3600 },
              },
            },
            hypotheses: {
              type: 'array',
              maxItems: 20,
              default: [],
              items: {
                oneOf: [
                  { $ref: '#/components/schemas/BreakdownHypothesis' },
                  { $ref: '#/components/schemas/UrgencyHypothesis' },
                  { $ref: '#/components/schemas/OvertimeHypothesis' },
                ],
              },
            },
            parentSimulationId: { type: 'string', format: 'uuid' },
          },
        },
        BreakdownHypothesis: {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'label', 'detail', 'resourceId', 'startAt', 'endAt'],
          properties: {
            kind: { const: 'breakdown' },
            label: { type: 'string', minLength: 1, maxLength: 200 },
            detail: { type: 'string', minLength: 1, maxLength: 1000 },
            resourceId: { type: 'string', format: 'uuid' },
            startAt: { type: 'string', format: 'date-time' },
            endAt: { type: 'string', format: 'date-time' },
          },
        },
        UrgencyHypothesis: {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'label', 'detail', 'workOrderId', 'weight'],
          properties: {
            kind: { const: 'urgency' },
            label: { type: 'string', minLength: 1, maxLength: 200 },
            detail: { type: 'string', minLength: 1, maxLength: 1000 },
            workOrderId: { type: 'string', format: 'uuid' },
            weight: { type: 'integer', exclusiveMinimum: 0, maximum: 100 },
            validUntil: { type: 'string', format: 'date-time' },
          },
        },
        OvertimeHypothesis: {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'label', 'detail', 'resourceId', 'startAt', 'endAt'],
          properties: {
            kind: { const: 'overtime' },
            label: { type: 'string', minLength: 1, maxLength: 200 },
            detail: { type: 'string', minLength: 1, maxLength: 1000 },
            resourceId: { type: 'string', format: 'uuid' },
            startAt: { type: 'string', format: 'date-time' },
            endAt: { type: 'string', format: 'date-time' },
          },
        },
        PublishProfile: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'baseProfileId', 'reason', 'profile'],
          properties: {
            schemaVersion: { const: 1 },
            baseProfileId: { type: 'string', format: 'uuid' },
            reason: { type: 'string', minLength: 1, maxLength: 1000 },
            profile: { $ref: '#/components/schemas/SchedulingProfileDefinition' },
          },
        },
        SchedulingProfileDefinition: {
          type: 'object',
          additionalProperties: false,
          required: ['code', 'priorities', 'objective', 'zones'],
          properties: {
            code: { type: 'string', minLength: 1, maxLength: 100 },
            priorities: { type: 'array', minItems: 6, maxItems: 6, uniqueItems: true, items: { type: 'object' } },
            objective: { type: 'object' },
            zones: { type: 'object' },
          },
        },
        PreviewProfile: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'workOrderIds'],
          properties: {
            schemaVersion: { const: 1 },
            profileId: { type: 'string', format: 'uuid' },
            profile: { $ref: '#/components/schemas/SchedulingProfileDefinition' },
            workOrderIds: { type: 'array', minItems: 2, maxItems: 2, uniqueItems: true, items: { type: 'string', format: 'uuid' } },
            referenceDate: { type: 'string', format: 'date-time' },
            horizonSeconds: { type: 'integer', minimum: 60, maximum: 90 * 24 * 3600 },
          },
        },
        SchedulingProfileView: { type: 'object' },
        ProfilePreviewView: { type: 'object' },
        ProfileListResponse: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'sectionId', 'profiles', 'correlationId'],
          properties: {
            schemaVersion: { const: 1 },
            sectionId: { type: 'string', format: 'uuid' },
            profiles: { type: 'array', items: { $ref: '#/components/schemas/SchedulingProfileView' } },
            correlationId: { type: 'string', format: 'uuid' },
          },
        },
        PublishProfileResponse: {
          allOf: [
            { $ref: '#/components/schemas/SchedulingProfileView' },
            {
              type: 'object',
              required: ['correlationId', 'rejoue'],
              properties: {
                correlationId: { type: 'string', format: 'uuid' },
                rejoue: { type: 'boolean' },
              },
            },
          ],
        },
        ProfilePreviewResponse: {
          allOf: [
            { $ref: '#/components/schemas/ProfilePreviewView' },
            {
              type: 'object',
              required: ['correlationId'],
              properties: { correlationId: { type: 'string', format: 'uuid' } },
            },
          ],
        },
        SimulationPreview: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'workOrderIds'],
          properties: {
            schemaVersion: { const: 1 },
            workOrderIds: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', format: 'uuid' } },
          },
        },
        SimulationApply: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'workOrderIds', 'previewToken', 'reason'],
          properties: {
            schemaVersion: { const: 1 },
            workOrderIds: { type: 'array', minItems: 1, maxItems: 1000, uniqueItems: true, items: { type: 'string', format: 'uuid' } },
            previewToken: { type: 'string', minLength: 1 },
            reason: { type: 'string', minLength: 1 },
          },
        },
        RestorePreview: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'reason'],
          properties: { schemaVersion: { const: 1 }, reason: { type: 'string', minLength: 1, maxLength: 1000 } },
        },
        RestoreApply: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'previewToken', 'reason'],
          properties: {
            schemaVersion: { const: 1 },
            previewToken: { type: 'string', minLength: 1 },
            reason: { type: 'string', minLength: 1, maxLength: 1000 },
          },
        },
        SimulationPreviewResponse: { type: 'object' },
        SimulationApplyResponse: { type: 'object' },
        RestorePreviewResponse: { type: 'object' },
        RestoreApplyResponse: { type: 'object' },
        SimulationAccepted: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'simulationId', 'jobId', 'correlationId', 'statusUrl'],
          properties: {
            schemaVersion: { const: 1 },
            simulationId: { type: 'string', format: 'uuid' },
            jobId: { type: 'string', format: 'uuid' },
            inputId: { type: 'string', format: 'uuid' },
            revision: { type: 'string', minLength: 1 },
            correlationId: { type: 'string', format: 'uuid' },
            statusUrl: { type: 'string', minLength: 1 },
          },
        },
        VerificationInterval: {
          type: 'object',
          additionalProperties: false,
          required: ['start', 'end'],
          properties: { start: { type: 'integer' }, end: { type: 'integer' } },
        },
        VerificationViolation: {
          type: 'object',
          additionalProperties: false,
          required: ['code', 'entity', 'entityId', 'detail'],
          properties: {
            code: { type: 'string', enum: [...VERIFICATION_CODES] },
            entity: { type: 'string', enum: ['input', 'result', 'operation', 'order', 'slot', 'workforcePool', 'lock', 'segment', 'objective', 'indicator', 'profile'] },
            entityId: { type: 'string', minLength: 1 },
            operationId: { type: 'string', format: 'uuid' },
            orderId: { type: 'string', format: 'uuid' },
            slotId: { type: 'string', format: 'uuid' },
            poolId: { type: 'string', format: 'uuid' },
            interval: { $ref: '#/components/schemas/VerificationInterval' },
            expected: {},
            observed: {},
            detail: { type: 'string', minLength: 1 },
          },
        },
        SolutionVerification: {
          type: 'object',
          additionalProperties: false,
          required: [
            'schemaVersion', 'controllerVersion', 'decision', 'physicalValid', 'complete', 'solverStatus',
            'optimalityDeclared', 'optimalityCertified', 'engagementCandidate', 'checkedAt',
            'inputFingerprint', 'resultFingerprint', 'correlationId', 'violations',
          ],
          properties: {
            schemaVersion: { const: 1 },
            controllerVersion: { type: 'string', minLength: 1 },
            decision: { type: 'string', enum: ['ACCEPTED', 'REJECTED'] },
            physicalValid: { type: 'boolean' },
            complete: { type: 'boolean' },
            solverStatus: { type: 'string', enum: ['OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN'] },
            optimalityDeclared: { type: 'boolean' },
            optimalityCertified: { const: false },
            engagementCandidate: { type: 'boolean' },
            checkedAt: { type: 'string', format: 'date-time' },
            inputFingerprint: { type: 'string', pattern: '^[0-9a-f]{64}$' },
            resultFingerprint: { type: 'string', pattern: '^[0-9a-f]{64}$' },
            correlationId: { type: 'string', format: 'uuid' },
            violations: { type: 'array', items: { $ref: '#/components/schemas/VerificationViolation' } },
          },
        },
        SimulationView: {
          type: 'object',
          additionalProperties: false,
          required: [
            'schemaVersion', 'simulationId', 'sectionId', 'cycle', 'label', 'parentSimulationId',
            'createdAt', 'updatedAt', 'resultat', 'correlationId',
          ],
          properties: {
            schemaVersion: { const: 1 },
            simulationId: { type: 'string', format: 'uuid' },
            sectionId: { type: 'string', format: 'uuid' },
            cycle: { type: 'string', enum: ['DRAFT', 'APPLIED', 'DISCARDED', 'STALE'] },
            label: { type: 'string' },
            parentSimulationId: { type: ['string', 'null'], format: 'uuid' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
            resultat: {
              type: ['object', 'null'],
              required: ['solverStatus', 'payload', 'createdAt'],
              properties: {
                solverStatus: { type: 'string', enum: ['OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN'] },
                payload: {
                  type: 'object',
                  required: ['verificationScope', 'verification'],
                  properties: {
                    verificationScope: { type: 'string', enum: ['supported-constraints', 'original-snapshot'] },
                    verification: { $ref: '#/components/schemas/SolutionVerification' },
                  },
                },
                createdAt: { type: 'string', format: 'date-time' },
              },
            },
            correlationId: { type: 'string', format: 'uuid' },
          },
        },
        JobView: { type: 'object' },
        MoveResult: { type: 'object' },
        PlanProjection: {
          type: 'object',
          required: ['schemaVersion', 'sectionId', 'version', 'etag', 'generatedAt', 'segments', 'operations', 'unplaced', 'diagnostics', 'totalRemainingSeconds'],
          properties: {
            schemaVersion: { type: 'integer' },
            sectionId: { type: 'string', format: 'uuid' },
            version: { type: 'integer', minimum: 0 },
            etag: { type: 'string' },
            generatedAt: { type: 'string', format: 'date-time' },
            segments: { type: 'array', items: { type: 'object' } },
            operations: { type: 'array', items: { type: 'object' } },
            unplaced: { type: 'array', items: { type: 'object' } },
            diagnostics: { type: 'array', items: { type: 'object' } },
            totalRemainingSeconds: { type: 'integer', minimum: 0 },
            nextCursor: { type: 'string' },
          },
        },
        VersionSummary: { type: 'object' },
      },
      securitySchemes: {
        sessionCookie: { type: 'apiKey', in: 'cookie', name: 'mespa_session' },
      },
    },
  }
}
