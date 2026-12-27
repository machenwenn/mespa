// Charge utile de santé de l'application web, calculée de façon pure.

export const SERVICE = 'web'
export const VERSION = '0.1.0'

export interface HealthPayload {
  status: 'ok'
  service: string
  version: string
  at: string
}

export function healthPayload(now: Date): HealthPayload {
  return {
    status: 'ok',
    service: SERVICE,
    version: VERSION,
    at: now.toISOString(),
  }
}
