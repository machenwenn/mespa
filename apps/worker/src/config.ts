// Configuration du worker, parsée et validée depuis l'environnement.

export const DATABASE_URL_DEFAUT = 'postgres://mespa:mespa@localhost:5432/mespa'
export const INTERVALLE_MS_DEFAUT = 30_000
export const INTERVALLE_MS_MIN = 1_000
export const INTERVALLE_MS_MAX = 600_000

export interface WorkerConfig {
  databaseUrl: string
  intervalMs: number
  once: boolean
  workerId: string
  leaseSeconds: number
  budgetSeconds: number
}

function parseBoundedInteger(raw: string | undefined, name: string, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} invalide : « ${raw} » (entier entre ${min} et ${max} attendu)`)
  }
  return value
}

function parseInterval(raw: string | undefined): number {
  return parseBoundedInteger(raw, 'MESPA_WORKER_INTERVAL_MS', INTERVALLE_MS_DEFAUT, INTERVALLE_MS_MIN, INTERVALLE_MS_MAX)
}

export function parseConfig(env: NodeJS.ProcessEnv): WorkerConfig {
  const databaseUrl = env.DATABASE_URL ?? DATABASE_URL_DEFAUT
  try {
    const url = new URL(databaseUrl)
    if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
      throw new Error('protocole attendu postgres: ou postgresql:')
    }
  } catch {
    throw new Error(`DATABASE_URL invalide : « ${databaseUrl} »`)
  }
  return {
    databaseUrl,
    intervalMs: parseInterval(env.MESPA_WORKER_INTERVAL_MS),
    once: env.MESPA_WORKER_ONCE === '1',
    workerId: env.MESPA_WORKER_ID ?? 'worker-local',
    leaseSeconds: parseBoundedInteger(env.MESPA_WORKER_LEASE_SECONDS, 'MESPA_WORKER_LEASE_SECONDS', 30, 1, 300),
    budgetSeconds: parseBoundedInteger(env.MESPA_WORKER_BUDGET_SECONDS, 'MESPA_WORKER_BUDGET_SECONDS', 30, 1, 3600),
  }
}
