import type { SimulationView } from '@mespa/contracts'

export interface ScenarioProblem {
  code?: string
  detail?: string
  recoveryAction?: string
  violations?: { code?: string; detail?: string }[]
}

export interface ScenarioRequestOptions {
  method?: 'GET' | 'POST' | 'DELETE'
  token?: string
  body?: unknown
  ifMatch?: number
  idempotencyKey?: string
}

export async function scenarioRequest(url: string, options: ScenarioRequestOptions = {}): Promise<{ status: number; payload: unknown }> {
  const method = options.method ?? 'GET'
  const headers: Record<string, string> = {}
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  if (options.token && method !== 'GET') headers['x-mespa-csrf'] = options.token
  if (options.ifMatch !== undefined) headers['if-match'] = `"plan-${options.ifMatch}"`
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey
  const response = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  return { status: response.status, payload: await response.json() }
}

export function scenarioError(payload: unknown, fallback: string): string {
  const problem = payload as ScenarioProblem
  const violation = problem.violations?.[0]
  return violation?.detail ?? problem.detail ?? fallback
}

export function formatScenarioSeconds(value: number | null | undefined, signed = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'non calculable'
  const sign = signed && value > 0 ? '+' : value < 0 ? '−' : ''
  const absolute = Math.abs(value)
  if (absolute >= 3600 && absolute % 3600 === 0) return `${sign}${absolute / 3600} h`
  if (absolute >= 60 && absolute % 60 === 0) return `${sign}${absolute / 60} min`
  return `${sign}${absolute} s`
}

export function formatScenarioDelta(
  value: number | null | undefined,
  lowerIsBetter: boolean | null = true,
  unit: 'seconds' | 'count' | 'ratio' = 'seconds',
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'non calculable'
  if (value === 0) {
    const label = unit === 'seconds' ? '0 s' : unit === 'ratio' ? '0 point de %' : '0'
    return `${label} · inchangé`
  }
  const favorable = lowerIsBetter === null ? null : lowerIsBetter ? value < 0 : value > 0
  const sensitivity = favorable === null ? 'à interpréter' : favorable ? 'favorable' : 'défavorable'
  if (unit === 'ratio') return `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value * 100).toFixed(1)} points de % · ${sensitivity}`
  if (unit === 'count') return `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value)} · ${sensitivity}`
  return `${formatScenarioSeconds(value, true)} · ${sensitivity}`
}

export const JOB_LABELS = {
  QUEUED: 'en attente',
  RUNNING: 'en cours',
  SUCCEEDED: 'terminé',
  FAILED: 'en échec',
  CANCELLED: 'annulé',
} as const

export const CYCLE_LABELS = {
  DRAFT: 'brouillon',
  APPLIED: 'appliqué',
  DISCARDED: 'abandonné',
  STALE: 'obsolète',
} as const

export type ApplicationRefusal =
  | 'DROIT'
  | 'CYCLE'
  | 'JOB'
  | 'SOLVER'
  | 'VERIFICATION'
  | 'PREVIEW'
  | 'REFERENCE'
  | 'CONFIRMATION'

export function applicationAccess(input: {
  scenario: SimulationView
  permissions: string[]
  currentVersion: number
  previewExpectedVersion: number | null
  confirmed: boolean
}): { allowed: boolean; reason: ApplicationRefusal | null } {
  const { scenario } = input
  if (!input.permissions.includes('aps.apply')) return { allowed: false, reason: 'DROIT' }
  if (scenario.cycle !== 'DRAFT') return { allowed: false, reason: 'CYCLE' }
  if (scenario.job.state !== 'SUCCEEDED') return { allowed: false, reason: 'JOB' }
  if (!scenario.solverStatus || !['OPTIMAL', 'FEASIBLE'].includes(scenario.solverStatus)) return { allowed: false, reason: 'SOLVER' }
  if (scenario.resultat?.verification?.decision !== 'ACCEPTED' || !scenario.resultat.verification.engagementCandidate) {
    return { allowed: false, reason: 'VERIFICATION' }
  }
  if (input.previewExpectedVersion === null) return { allowed: false, reason: 'PREVIEW' }
  if (input.previewExpectedVersion !== input.currentVersion || scenario.planVersion !== input.currentVersion) {
    return { allowed: false, reason: 'REFERENCE' }
  }
  if (!input.confirmed) return { allowed: false, reason: 'CONFIRMATION' }
  return { allowed: true, reason: null }
}

export const APPLICATION_REFUSAL_LABELS: Record<ApplicationRefusal, string> = {
  DROIT: 'Le droit aps.apply est requis.',
  CYCLE: 'Le scénario n’est plus un brouillon.',
  JOB: 'Le calcul n’est pas terminé avec succès.',
  SOLVER: 'Seuls les statuts OPTIMAL et FEASIBLE avec solution sont engageables.',
  VERIFICATION: 'Le contrôleur n’a pas accepté ce résultat comme candidat à l’engagement.',
  PREVIEW: 'Une prévisualisation serveur à jour est requise.',
  REFERENCE: 'La version engagée a changé : nouvelle prévisualisation requise.',
  CONFIRMATION: 'Cochez la confirmation explicite avant d’appliquer.',
}
