#!/usr/bin/env node
// PERF-01 (MES-016) : mesure des cibles de performance provisoires.
// Cibles (docs/recette/README.md) : lecture API < 500 ms, vue initiale < 2 s,
// interaction locale < 200 ms, mutation < 1 s, simulation 1 000 opérations < 60 s.
//
// Usage : node scripts/perf-01.mjs
// Nécessite une base migrée et le serveur web démarré pour les mesures API.
// Définir MESPA_SECTION et MESPA_SESSION_COOKIE (cookie mespa_session complet) pour les lectures API.
// Les mesures domaine (calcul d'indicateurs, vérificateur) tournent sans base.

import { performance } from 'node:perf_hooks'

const URL_BASE = process.env.MESPA_URL ?? 'http://localhost:3000'
const SECTION_ID = process.env.MESPA_SECTION ?? ''

const cibles = [
  { nom: 'lecture API (plan)', cibleMs: 500 },
  { nom: 'vue initiale (page Gantt)', cibleMs: 2000 },
  { nom: 'mutation (déplacement)', cibleMs: 1000 },
  { nom: 'simulation 1 000 opérations', cibleMs: 60_000 },
]

function mesurer(nom, fn, iterations = 5) {
  const temps = []
  for (let i = 0; i < iterations; i++) {
    const debut = performance.now()
    fn()
    temps.push(performance.now() - debut)
  }
  temps.sort((a, b) => a - b)
  const p50 = temps[Math.floor(temps.length / 2)]
  const p95 = temps[Math.floor(temps.length * 0.95)]
  return { nom, p50: Math.round(p50 * 100) / 100, p95: Math.round(p95 * 100) / 100, iterations }
}

async function mesurerAsync(nom, fn, iterations = 3) {
  const temps = []
  for (let i = 0; i < iterations; i++) {
    const debut = performance.now()
    await fn()
    temps.push(performance.now() - debut)
  }
  temps.sort((a, b) => a - b)
  const p50 = temps[Math.floor(temps.length / 2)]
  const p95 = temps[Math.floor(temps.length * 0.95)]
  return { nom, p50: Math.round(p50 * 100) / 100, p95: Math.round(p95 * 100) / 100, iterations }
}

async function main() {
  console.log('=== PERF-01 · Mesures de performance MESPA ===\n')
  console.log(`Cible : ${URL_BASE}\n`)

  const resultats = []

  // --- Mesures domaine (sans base) ---
  console.log('--- Mesures domaine (fonctions pures) ---')
  try {
    const { calculerIndicateurs } = await import('../packages/domain/dist/indicateurs.js')
    const { verifierPlan } = await import('../packages/domain/dist/verificateur.js')

    // Jeu de 1 000 opérations synthetic.
    const operations = Array.from({ length: 1000 }, (_, i) => ({
      id: `op-${i}`,
      orderId: `OF-${Math.floor(i / 5)}`,
      durationSeconds: 3600,
      interruptible: false,
      minDelaySeconds: 0,
      slotIds: [`slot-${i % 20}`],
      setupSeconds: 0,
      workforce: [],
      started: false,
      urgent: false,
      createdSeconds: 0,
      dueSeconds: 86400,
    }))
    const segments = operations.map((op, i) => ({
      operationId: op.id,
      slotId: op.slotIds[0],
      start: (i % 20) * 3600,
      end: (i % 20) * 3600 + 3600,
    }))
    const slots = Array.from({ length: 20 }, (_, i) => ({
      id: `slot-${i}`,
      windows: [{ start: 0, end: 200 * 3600 }],
    }))

    resultats.push(mesurer('vérificateur 1 000 ops / 1 000 segments', () => {
      verifierPlan({
        horizonSeconds: 200 * 3600,
        operations,
        slots,
        segments,
        workforcePools: [],
        zones: { frozenUntilSeconds: 0, limitedUntilSeconds: 0 },
        nowSeconds: 0,
      })
    }))

    resultats.push(mesurer('indicateurs 1 000 ops', () => {
      calculerIndicateurs({
        operations,
        segments,
        fenetre: { debut: 0, fin: 200 * 3600 },
        maintenantSeconds: 0,
      })
    }))
  } catch (e) {
    console.log(`  (domaine non mesurable : ${e.message})`)
  }

  // --- Mesures API (nécessite le serveur) ---
  if (SECTION_ID) {
    console.log('\n--- Mesures API (serveur requis) ---')
    const sessionCookie = process.env.MESPA_SESSION_COOKIE ?? ''
    if (!sessionCookie.includes('mespa_session=')) {
      throw new Error('MESPA_SESSION_COOKIE doit contenir le cookie mespa_session pour les mesures API')
    }
    const headers = { cookie: sessionCookie }

    try {
      const r = await mesurerAsync('GET plan (projection)', async () => {
        const res = await fetch(`${URL_BASE}/api/v1/sections/${SECTION_ID}/plan`, { headers })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        await res.json()
      })
      resultats.push(r)
    } catch (e) {
      console.log(`  (API plan non mesurable : ${e.message})`)
    }

    try {
      const r = await mesurerAsync('GET versions (historique)', async () => {
        const res = await fetch(`${URL_BASE}/api/v1/sections/${SECTION_ID}/versions`, { headers })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        await res.json()
      })
      resultats.push(r)
    } catch (e) {
      console.log(`  (API versions non mesurable : ${e.message})`)
    }

    try {
      const r = await mesurerAsync('GET page Gantt', async () => {
        const res = await fetch(`${URL_BASE}/planning/${SECTION_ID}`, { headers })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        await res.text()
      })
      resultats.push(r)
    } catch (e) {
      console.log(`  (page Gantt non mesurable : ${e.message})`)
    }
  } else {
    console.log('\n--- Mesures API ignorées (MESPA_SECTION non défini) ---')
  }

  // --- Rapport ---
  console.log('\n=== Rapport ===')
  console.log('Mesure'.padEnd(45) + 'p50 (ms)'.padStart(10) + 'p95 (ms)'.padStart(10) + '  Cible')
  console.log('-'.repeat(75))
  for (const r of resultats) {
    const cible = cibles.find(c => r.nom.includes(c.nom.split(' ')[0]))
    const cibleTxt = cible ? `< ${cible.cibleMs} ms` : ''
    const depasse = cible && r.p95 > cible.cibleMs ? '  ⚠ DÉPASSÉ' : ''
    console.log(r.nom.padEnd(45) + String(r.p50).padStart(10) + String(r.p95).padStart(10) + `  ${cibleTxt}${depasse}`)
  }

  console.log('\nMatériel et conditions à documenter dans le compte rendu de recette.')
  console.log('Les cibles sont provisoires (docs/recette/README.md) et à recalibrer sur site.')
}

main().catch(e => {
  console.error(e)
  process.exitCode = 1
})
