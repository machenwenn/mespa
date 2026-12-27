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
}

function parseInterval(raw: string | undefined): number {
  if (raw === undefined || raw === '') return INTERVALLE_MS_DEFAUT
  const value = Number(raw)
  if (!Number.isInteger(value) || value < INTERVALLE_MS_MIN || value > INTERVALLE_MS_MAX) {
    throw new Error(
      `MESPA_WORKER_INTERVAL_MS invalide : « ${raw} » (entier entre ${INTERVALLE_MS_MIN} et ${INTERVALLE_MS_MAX} ms attendu)`,
    )
  }
  return value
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
  }
}
