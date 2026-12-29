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
const csrfSecurity = [{ csrfCookie: [], csrfHeader: [] }]
const mfaSecurity = [{ mfaPendingCookie: [], csrfCookie: [], csrfHeader: [] }]
const administrationSecurity = [{ sessionCookie: [], csrfCookie: [], csrfHeader: [] }]

function jsonRef(name: string): { content: Record<string, { schema: unknown }> } {
  return { content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}` } } } }
}

function problemResponses(...status: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const s of status) out[s] = { description: 'Erreur métier', ...{ content: { 'application/problem+json': { schema: { $ref: problemRef } } } } }
  return out
}

const uuid = { type: 'string', format: 'uuid' }
const iso = { type: 'string', format: 'date-time' }
const reason = { type: 'string', minLength: 1, maxLength: 1000 }
const code = { type: 'string', minLength: 1, maxLength: 80 }
const version = { type: 'integer', minimum: 1 }
const nullableIso = { type: ['string', 'null'], format: 'date-time' }
const scope = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'refId'],
  properties: { kind: { type: 'string', enum: ['site', 'section', 'resource'] }, refId: uuid },
}

function adminVariant(kind: string, properties: Record<string, unknown>, required: string[] = []) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['schemaVersion', 'kind', 'reason', ...required],
    properties: {
      schemaVersion: { const: 1 },
      kind: { const: kind },
      reason,
      ...properties,
    },
  }
}

const adminCommandSchema = {
  oneOf: [
    adminVariant('site.create', { code, timezone: { type: 'string', minLength: 1, maxLength: 64 } }, ['code', 'timezone']),
    adminVariant('section.create', { siteId: uuid, code, name: { type: 'string', minLength: 1, maxLength: 200 } }, ['siteId', 'code', 'name']),
    adminVariant('resource.create', {
      sectionId: uuid,
      code,
      resourceKind: { type: 'string', enum: ['machine', 'poste'] },
      slots: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'object' } },
    }, ['sectionId', 'code', 'resourceKind', 'slots']),
    adminVariant('resource.update', {
      resourceId: uuid,
      expectedVersion: version,
      code,
      disabledAt: nullableIso,
      validFrom: nullableIso,
      validTo: nullableIso,
    }, ['resourceId', 'expectedVersion', 'code']),
    adminVariant('resource-group.create', {
      sectionId: uuid,
      code,
      slotIds: { type: 'array', minItems: 1, maxItems: 64, uniqueItems: true, items: uuid },
    }, ['sectionId', 'code', 'slotIds']),
    adminVariant('calendar.create', {
      siteId: uuid,
      label: { type: 'string', minLength: 1, maxLength: 200 },
      cycles: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'object' } },
      exceptions: { type: 'array', maxItems: 100, items: { type: 'object' } },
    }, ['siteId', 'label', 'cycles']),
    adminVariant('calendar.assign', {
      calendarId: uuid,
      cycleId: uuid,
      resourceId: uuid,
      poolId: uuid,
      fromAt: iso,
      toAt: iso,
    }, ['calendarId', 'cycleId', 'fromAt', 'toAt']),
    adminVariant('calendar.exception', {
      calendarId: uuid,
      exception: { type: 'object' },
    }, ['calendarId', 'exception']),
    adminVariant('workforce.create', {
      sectionId: uuid,
      code,
      windows: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'object' } },
    }, ['sectionId', 'code', 'windows']),
    adminVariant('workforce.share', {
      poolId: uuid,
      sectionId: uuid,
    }, ['poolId', 'sectionId']),
    adminVariant('routing.draft', {
      siteId: uuid,
      articleCode: code,
      unit: { type: 'string', minLength: 1, maxLength: 40 },
      revisionCode: code,
      revisionVersion: version,
      routingCode: code,
      routingVersion: version,
      validFrom: iso,
      validTo: iso,
      steps: { type: 'array', minItems: 1, maxItems: 100, items: { $ref: '#/components/schemas/RoutingStepInput' } },
    }, ['siteId', 'articleCode', 'unit', 'revisionCode', 'revisionVersion', 'routingCode', 'routingVersion', 'steps']),
    adminVariant('routing.publish', { routingId: uuid, expectedVersion: version }, ['routingId', 'expectedVersion']),
    adminVariant('work-order.create', {
      sectionId: uuid,
      articleRevisionId: uuid,
      quantity: { type: 'number', exclusiveMinimum: 0 },
      unit: { type: 'string', minLength: 1, maxLength: 40 },
      dueAt: iso,
      externalRef: { type: 'object' },
      urgency: { type: 'object' },
    }, ['sectionId', 'articleRevisionId', 'quantity', 'unit']),
    adminVariant('work-order.release', {
      workOrderId: uuid,
      expectedVersion: version,
      confirmation: { const: true },
    }, ['workOrderId', 'expectedVersion', 'confirmation']),
    adminVariant('work-order.progress', {
      operationId: uuid,
      expectedVersion: version,
      quantityConforme: { type: 'number', minimum: 0 },
      resteAFaire: { type: 'integer', minimum: 0 },
      at: iso,
      completedPhases: { type: 'array', maxItems: 3, uniqueItems: true, items: { type: 'string', enum: ['setup', 'startup', 'run'] } },
      occupied: { type: 'boolean' },
      occupancyCertain: { type: 'boolean' },
      workStartedAt: iso,
    }, ['operationId', 'expectedVersion', 'quantityConforme', 'at']),
    adminVariant('user.create', {
      email: { type: 'string', format: 'email' },
      displayName: { type: 'string', minLength: 1, maxLength: 200 },
      password: { type: 'string', minLength: 12, maxLength: 128 },
      roleCode: { type: 'string', enum: ['admin', 'ordonnanceur', 'superviseur', 'lecteur'] },
      scope,
    }, ['email', 'displayName', 'password', 'roleCode', 'scope']),
    adminVariant('user.role.grant', {
      userId: uuid,
      expectedVersion: version,
      roleCode: { type: 'string', enum: ['admin', 'ordonnanceur', 'superviseur', 'lecteur'] },
      scope,
    }, ['userId', 'expectedVersion', 'roleCode', 'scope']),
    adminVariant('user.role.revoke', {
      userId: uuid,
      expectedVersion: version,
      roleCode: { type: 'string', enum: ['admin', 'ordonnanceur', 'superviseur', 'lecteur'] },
      scope,
    }, ['userId', 'expectedVersion', 'roleCode', 'scope']),
    adminVariant('user.disable', { userId: uuid, expectedVersion: version, disabled: { type: 'boolean' } }, ['userId', 'expectedVersion', 'disabled']),
    adminVariant('user.mfa.reset', { userId: uuid, expectedVersion: version }, ['userId', 'expectedVersion']),
  ],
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
      '/api/v1/auth/csrf': {
        get: {
          summary: 'Émettre le jeton CSRF en double soumission',
          security: [],
          responses: { 200: { description: 'Jeton CSRF et cookie associé', ...jsonRef('CsrfToken') } },
        },
      },
      '/api/v1/auth/bootstrap': {
        post: {
          summary: 'Amorcer une seule fois le premier administrateur global',
          security: csrfSecurity,
          requestBody: jsonRef('BootstrapLocal'),
          responses: { 201: { description: 'Enrôlement MFA requis' }, ...problemResponses('403', '409', '422') },
        },
      },
      '/api/v1/auth/login': {
        post: {
          summary: 'Authentifier un compte local avec Argon2id et TOTP',
          security: csrfSecurity,
          requestBody: jsonRef('LoginLocal'),
          responses: { 200: { description: 'Session ou enrôlement MFA requis' }, ...problemResponses('401', '403', '422') },
        },
      },
      '/api/v1/auth/mfa': {
        post: {
          summary: 'Terminer l’enrôlement TOTP avec le cookie MFA pendant',
          security: mfaSecurity,
          requestBody: jsonRef('MfaEnrollment'),
          responses: { 200: { description: 'Session authentifiée' }, ...problemResponses('401', '403', '422') },
        },
      },
      '/api/v1/auth/logout': {
        post: {
          summary: 'Révoquer la session courante',
          security: administrationSecurity,
          requestBody: jsonRef('LogoutLocal'),
          responses: { 200: { description: 'Session révoquée' }, ...problemResponses('403', '422') },
        },
      },
      '/api/v1/administration/commands': {
        post: {
          summary: 'Exécuter une commande d’administration scopée, versionnée et idempotente',
          security: administrationSecurity,
          parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } }],
          requestBody: jsonRef('AdminCommand'),
          responses: { 200: { description: 'Effet persisté, audité et reçu idempotent' }, ...problemResponses('401', '403', '404', '409', '412', '422', '428') },
        },
      },
      '/api/v1/administration/calendar-preview': {
        post: {
          summary: 'Aperçu journalier OUVERT, FERME, ZERO et INCONNU sans mutation',
          security: administrationSecurity,
          requestBody: jsonRef('CalendarPreviewQuery'),
          responses: { 200: { description: 'Intervalles en UTC et fuseau du site' }, ...problemResponses('401', '403', '404', '422') },
        },
      },
      '/api/v1/administration/release-preview': {
        post: {
          summary: 'Calculer la libération depuis la gamme serveur sans la figer',
          security: administrationSecurity,
          requestBody: jsonRef('ReleasePreviewQuery'),
          responses: { 200: { description: 'Charge détaillée calculée par le serveur' }, ...problemResponses('401', '403', '404', '409', '422') },
        },
      },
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
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 200 } },
            { name: 'operationId', in: 'query', schema: uuid },
            { name: 'search', in: 'query', schema: { type: 'string', maxLength: 200 } },
            { name: 'unplacedCursor', in: 'query', schema: { type: 'string' } },
            { name: 'includeCompleted', in: 'query', schema: { type: 'string', enum: ['true', 'false'] } },
          ],
          responses: { 200: { description: 'Projection active bornée, agrégats et curseurs', ...jsonRef('PlanProjection') }, ...problemResponses('401', '403', '404', '412', '422') },
        },
      },
      '/api/v1/operations/{id}/move': {
        post: {
          summary: 'Translation temporelle stricte de l’opération entière',
          security: administrationSecurity,
          parameters: [
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonRef('MoveOperation'),
          responses: { 200: { description: 'Déplacement appliqué', ...jsonRef('MoveResult') }, ...problemResponses('401', '403', '404', '409', '412', '422') },
        },
      },
      '/api/v1/operations/{id}/assign': {
        post: {
          summary: 'Affectation initiale distincte avec durée et éligibilité relues par le serveur',
          security: administrationSecurity,
          parameters: [
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonRef('AssignOperation'),
          responses: { 200: { description: 'Affectation appliquée', ...jsonRef('MoveResult') }, ...problemResponses('401', '403', '404', '409', '412', '422', '428') },
        },
      },
      '/api/v1/operations/{id}/locks': {
        post: {
          summary: 'Poser un verrou sur une opération',
          security: administrationSecurity,
          parameters: [
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonRef('CreateLock'),
          responses: { 201: { description: 'Verrou posé', ...jsonRef('LockResult') }, ...problemResponses('401', '403', '404', '409', '412', '422', '428') },
        },
      },
      '/api/v1/locks/{id}': {
        delete: {
          summary: 'Retirer un verrou selon la portée et le motif',
          security: administrationSecurity,
          parameters: [
            { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          requestBody: jsonRef('CreateLock'),
          responses: { 200: { description: 'Verrou retiré' }, ...problemResponses('401', '403', '404', '409', '412', '422', '428') },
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
      '/api/v1/sections/{id}/scenarios': {
        get: {
          summary: 'Lister les scénarios persistés d’une section avec pagination keyset',
          security,
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
            { name: 'cursor', in: 'query', schema: { type: 'string' } },
          ],
          responses: { 200: { description: 'Scénarios et jobs relus depuis PostgreSQL', ...jsonRef('ScenarioListResponse') }, ...problemResponses('401', '403', '404', '422') },
        },
      },
      '/api/v1/sections/{id}/scenario-options': {
        get: {
          summary: 'Lire les OF, ressources, permissions et la version pour paramétrer un scénario',
          security,
          responses: { 200: { description: 'Options réelles sans données de substitution', ...jsonRef('ScenarioOptionsResponse') }, ...problemResponses('401', '403', '404') },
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
      '/api/v1/sections/{id}/compare': {
        get: {
          summary: 'Comparer les indicateurs de deux versions engagées',
          security,
          parameters: [
            { name: 'from', in: 'query', required: true, schema: { type: 'integer', minimum: 0 } },
            { name: 'to', in: 'query', required: true, schema: { type: 'integer', minimum: 0 } },
          ],
          responses: { 200: { description: 'Écarts signés calculés par le domaine', ...jsonRef('VersionComparisonResponse') }, ...problemResponses('401', '403', '404', '422') },
        },
      },
      '/api/v1/sections/{id}/versions': {
        get: {
          summary: 'Versions du plan, auteurs, paramètres et différences autorisées',
          security,
          responses: { 200: { description: 'Historique', ...jsonRef('VersionListResponse') }, ...problemResponses('401', '403', '404') },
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
          summary: 'Flux SSE authentifié non destructif, reprise sur curseur et plan.reset si relecture requise',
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
        CsrfToken: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'token'],
          properties: { schemaVersion: { const: 1 }, token: { type: 'string', minLength: 32 } },
        },
        BootstrapLocal: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'email', 'displayName', 'password', 'siteCode', 'timezone'],
          properties: {
            schemaVersion: { const: 1 },
            email: { type: 'string', format: 'email' },
            displayName: { type: 'string', minLength: 1, maxLength: 200 },
            password: { type: 'string', minLength: 12, maxLength: 128 },
            siteCode: code,
            timezone: { type: 'string', minLength: 1, maxLength: 64 },
          },
        },
        LoginLocal: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'email', 'password'],
          properties: {
            schemaVersion: { const: 1 },
            email: { type: 'string', format: 'email' },
            password: { type: 'string', minLength: 12, maxLength: 128 },
            totpCode: { type: 'string', pattern: '^[0-9]{6}$' },
          },
        },
        MfaEnrollment: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'code'],
          properties: { schemaVersion: { const: 1 }, code: { type: 'string', pattern: '^[0-9]{6}$' } },
        },
        LogoutLocal: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion'],
          properties: { schemaVersion: { const: 1 } },
        },
        AdminCommand: adminCommandSchema,
        CalendarPreviewQuery: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'sectionId', 'resourceId', 'poolId', 'date'],
          properties: {
            schemaVersion: { const: 1 },
            sectionId: uuid,
            resourceId: uuid,
            poolId: uuid,
            date: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' },
          },
        },
        ReleasePreviewQuery: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'workOrderId'],
          properties: { schemaVersion: { const: 1 }, workOrderId: uuid },
        },
        RoutingStepInput: {
          type: 'object',
          additionalProperties: false,
          required: [
            'code', 'position', 'quantityReference', 'quantityUnit', 'rawTimeSeconds', 'rawTimeUnit',
            'setupSeconds', 'startupSeconds', 'efficiencyRatio', 'efficiencyUnit', 'interruptible',
            'pauseRule', 'slotIds',
          ],
          properties: {
            code,
            position: version,
            quantityReference: { type: 'number', exclusiveMinimum: 0 },
            quantityUnit: { type: 'string', minLength: 1, maxLength: 40 },
            rawTimeSeconds: { type: 'integer', minimum: 0 },
            rawTimeUnit: { const: 'second' },
            setupSeconds: { type: 'integer', minimum: 0 },
            startupSeconds: { type: 'integer', minimum: 0 },
            efficiencyRatio: { type: 'number', exclusiveMinimum: 0 },
            efficiencyUnit: { const: 'ratio' },
            interruptible: { type: 'boolean' },
            pauseRule: { type: 'string', enum: ['AUCUNE', 'PAUSES_EXCLUES'] },
            setupKey: { type: 'string', minLength: 1, maxLength: 80 },
            slotIds: { type: 'array', maxItems: 32, uniqueItems: true, items: uuid },
            groupIds: { type: 'array', maxItems: 32, uniqueItems: true, items: uuid },
            workforce: { type: 'array', maxItems: 32, items: { type: 'object' } },
            predecessors: { type: 'array', maxItems: 32, items: { type: 'object' } },
          },
        },
        CreateWorkOrder: { type: 'object' },
        ReleaseWorkOrder: { type: 'object' },
        MoveOperation: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'startAt', 'reason'],
          properties: {
            schemaVersion: { const: 1 },
            startAt: iso,
            lock: { type: 'boolean', default: false },
            reason,
          },
        },
        AssignOperation: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'slotId', 'startAt', 'reason'],
          properties: {
            schemaVersion: { const: 1 },
            slotId: uuid,
            startAt: iso,
            lock: { type: 'boolean', default: false },
            reason,
          },
        },
        CreateLock: {
          type: 'object',
          additionalProperties: false,
          required: ['schemaVersion', 'reason'],
          properties: { schemaVersion: { const: 1 }, reason },
        },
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
        SimulationSummary: {
          type: 'object',
          required: [
            'schemaVersion', 'simulationId', 'sectionId', 'cycle', 'label', 'parentSimulationId', 'authorId',
            'createdAt', 'updatedAt', 'job', 'solverStatus', 'verificationDecision', 'referenceDate',
            'horizonSeconds', 'selection', 'profileId', 'profileVersion', 'planVersion', 'planVersionId', 'correlationId',
          ],
          properties: {
            schemaVersion: { const: 1 },
            simulationId: uuid,
            sectionId: uuid,
            cycle: { type: 'string', enum: ['DRAFT', 'APPLIED', 'DISCARDED', 'STALE'] },
            label: { type: 'string' },
            parentSimulationId: { type: ['string', 'null'], format: 'uuid' },
            authorId: { type: ['string', 'null'], format: 'uuid' },
            createdAt: iso,
            updatedAt: iso,
            job: { $ref: '#/components/schemas/JobView' },
            solverStatus: { type: ['string', 'null'], enum: ['OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN', null] },
            verificationDecision: { type: ['string', 'null'], enum: ['ACCEPTED', 'REJECTED', null] },
            referenceDate: { type: ['string', 'null'], format: 'date-time' },
            horizonSeconds: { type: ['integer', 'null'], minimum: 1 },
            selection: { type: 'array', items: uuid },
            profileId: { type: ['string', 'null'], format: 'uuid' },
            profileVersion: { type: ['integer', 'null'], minimum: 1 },
            planVersion: { type: ['integer', 'null'], minimum: 0 },
            planVersionId: { type: ['string', 'null'], format: 'uuid' },
            correlationId: { type: 'string', format: 'uuid' },
          },
        },
        SimulationView: {
          allOf: [{ $ref: '#/components/schemas/SimulationSummary' }],
          type: 'object',
          required: ['input', 'inputError', 'resultat', 'permissions'],
          properties: {
            input: { type: ['object', 'null'] },
            inputError: { type: ['string', 'null'] },
            resultat: {
              type: ['object', 'null'],
              required: ['solverStatus', 'payload', 'verification', 'createdAt'],
              properties: {
                solverStatus: { type: 'string', enum: ['OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN'] },
                payload: { type: 'object' },
                verification: { anyOf: [{ $ref: '#/components/schemas/SolutionVerification' }, { type: 'null' }] },
                metrics: { type: 'object', additionalProperties: true },
                createdAt: iso,
              },
            },
            permissions: { type: 'array', items: { type: 'string' } },
          },
        },
        ScenarioListResponse: {
          type: 'object',
          required: ['schemaVersion', 'sectionId', 'scenarios', 'correlationId'],
          properties: {
            schemaVersion: { const: 1 },
            sectionId: uuid,
            scenarios: { type: 'array', items: { $ref: '#/components/schemas/SimulationSummary' } },
            nextCursor: { type: 'string' },
            correlationId: { type: 'string', format: 'uuid' },
          },
        },
        ScenarioOptionsResponse: {
          type: 'object',
          required: ['schemaVersion', 'sectionId', 'serverTime', 'planVersion', 'workOrders', 'resources', 'permissions', 'correlationId'],
          properties: {
            schemaVersion: { const: 1 },
            sectionId: uuid,
            serverTime: iso,
            planVersion: { type: 'integer', minimum: 0 },
            workOrders: { type: 'array', items: { type: 'object' } },
            resources: { type: 'array', items: { type: 'object' } },
            permissions: { type: 'array', items: { type: 'string' } },
            correlationId: { type: 'string', format: 'uuid' },
          },
        },
        JobView: {
          type: 'object',
          required: [
            'schemaVersion', 'jobId', 'simulationId', 'sectionId', 'state', 'progress', 'attempt',
            'createdAt', 'updatedAt', 'finishedAt', 'elapsedSeconds', 'budgetSeconds', 'lastError', 'correlationId',
          ],
          properties: {
            schemaVersion: { const: 1 },
            jobId: uuid,
            simulationId: uuid,
            sectionId: uuid,
            state: { type: 'string', enum: ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] },
            progress: { type: ['number', 'null'], minimum: 0, maximum: 1 },
            attempt: { type: 'integer', minimum: 0 },
            createdAt: iso,
            updatedAt: iso,
            finishedAt: { type: ['string', 'null'], format: 'date-time' },
            elapsedSeconds: { type: 'integer', minimum: 0 },
            budgetSeconds: { type: ['integer', 'null'], minimum: 1 },
            lastError: { type: ['string', 'null'] },
            correlationId: { type: 'string', format: 'uuid' },
          },
        },
        MoveResult: { type: 'object' },
        LockResult: { type: 'object' },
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
            from: iso,
            to: iso,
            referenceAt: iso,
            section: { type: 'object' },
            resources: { type: 'array', items: { type: 'object' } },
            locks: { type: 'array', items: { type: 'object' } },
            zones: { type: 'object' },
            slotLoads: { type: 'array', items: { type: 'object' } },
            workforceCurve: { type: 'array', items: { type: 'object' } },
            dependencies: { type: 'array', items: { type: 'object' } },
            operationDetails: { type: 'array', items: { type: 'object' } },
            permissions: { type: 'array', items: { type: 'string' } },
            unplacedTotal: { type: 'integer', minimum: 0 },
            unplacedNextCursor: { type: 'string' },
            operationComplete: { type: 'boolean' },
            warnings: { type: 'array', items: { type: 'string' } },
            sourceRevision: { type: 'string', pattern: '^[0-9a-f]{64}$' },
          },
        },
        VersionSummary: { type: 'object' },
        VersionListResponse: {
          type: 'object',
          required: ['schemaVersion', 'sectionId', 'versions', 'correlationId'],
          properties: {
            schemaVersion: { const: 1 },
            sectionId: uuid,
            versions: { type: 'array', items: { $ref: '#/components/schemas/VersionSummary' } },
            correlationId: { type: 'string', format: 'uuid' },
          },
        },
        VersionComparisonResponse: {
          type: 'object',
          required: ['schemaVersion', 'sectionId', 'from', 'to', 'ecarts', 'correlationId'],
          properties: {
            schemaVersion: { const: 1 },
            sectionId: uuid,
            from: { type: 'object' },
            to: { type: 'object' },
            ecarts: { type: 'object' },
            correlationId: { type: 'string', format: 'uuid' },
          },
        },
      },
      securitySchemes: {
        sessionCookie: { type: 'apiKey', in: 'cookie', name: 'mespa_session' },
        mfaPendingCookie: { type: 'apiKey', in: 'cookie', name: 'mespa_mfa_pending' },
        csrfCookie: { type: 'apiKey', in: 'cookie', name: 'mespa_csrf' },
        csrfHeader: { type: 'apiKey', in: 'header', name: 'x-mespa-csrf' },
      },
    },
  }
}
