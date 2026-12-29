import { describe, expect, it } from 'vitest'

import { DATABASE_URL_DEFAUT, INTERVALLE_MS_DEFAUT, parseConfig } from '../src/config.js'

describe('parseConfig', () => {
  it('applique les valeurs par défaut hors variables d’environnement', () => {
    expect(parseConfig({})).toEqual({
      databaseUrl: DATABASE_URL_DEFAUT,
      intervalMs: INTERVALLE_MS_DEFAUT,
      once: false,
      workerId: 'worker-local',
      leaseSeconds: 30,
      budgetSeconds: 30,
    })
  })

  it('accepte une URL PostgreSQL explicite et le mode unique', () => {
    const config = parseConfig({
      DATABASE_URL: 'postgres://mespa:mespa@db:5432/mespa',
      MESPA_WORKER_INTERVAL_MS: '5000',
      MESPA_WORKER_ONCE: '1',
      MESPA_WORKER_ID: 'worker-test',
      MESPA_WORKER_LEASE_SECONDS: '2',
      MESPA_WORKER_BUDGET_SECONDS: '7',
    })
    expect(config).toEqual({
      databaseUrl: 'postgres://mespa:mespa@db:5432/mespa',
      intervalMs: 5000,
      once: true,
      workerId: 'worker-test',
      leaseSeconds: 2,
      budgetSeconds: 7,
    })
  })

  it('rejette une URL invalide', () => {
    expect(() => parseConfig({ DATABASE_URL: 'http://exemple' })).toThrow(/DATABASE_URL invalide/)
    expect(() => parseConfig({ DATABASE_URL: 'pas une url' })).toThrow(/DATABASE_URL invalide/)
  })

  it('rejette un intervalle hors bornes ou non entier', () => {
    expect(() => parseConfig({ MESPA_WORKER_INTERVAL_MS: '500' })).toThrow(/MESPA_WORKER_INTERVAL_MS invalide/)
    expect(() => parseConfig({ MESPA_WORKER_INTERVAL_MS: '2.5' })).toThrow(/MESPA_WORKER_INTERVAL_MS invalide/)
    expect(() => parseConfig({ MESPA_WORKER_INTERVAL_MS: '999999' })).toThrow(/MESPA_WORKER_INTERVAL_MS invalide/)
  })

  it('borne le bail et le budget mural injectés pour la recette', () => {
    expect(() => parseConfig({ MESPA_WORKER_LEASE_SECONDS: '0' })).toThrow(/MESPA_WORKER_LEASE_SECONDS invalide/)
    expect(() => parseConfig({ MESPA_WORKER_LEASE_SECONDS: '1.5' })).toThrow(/MESPA_WORKER_LEASE_SECONDS invalide/)
    expect(() => parseConfig({ MESPA_WORKER_BUDGET_SECONDS: '0' })).toThrow(/MESPA_WORKER_BUDGET_SECONDS invalide/)
    expect(() => parseConfig({ MESPA_WORKER_BUDGET_SECONDS: '3601' })).toThrow(/MESPA_WORKER_BUDGET_SECONDS invalide/)
  })
})
