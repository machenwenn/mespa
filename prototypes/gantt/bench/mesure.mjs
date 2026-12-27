// Mesure initiale du rendu virtualisé de 5 000 segments (MES-003).
// Génère 5 000 segments sur 200 ressources (horizon 30 jours), puis mesure la
// construction de la liste de rendu pour des fenêtres de 8 h balayées sur
// l'horizon. Le résultat est écrit dans bench/dernier-mesure.json avec le
// matériel constaté. Aucune dépendance externe.

import { writeFileSync } from 'node:fs'
import { cpus, totalmem, platform, arch } from 'node:os'
import { performance } from 'node:perf_hooks'

import { genererSegments } from '../src/donnees.ts'
import { indexerParRessource, visiblesDans, decrireRendu } from '../src/fenetrage.ts'

const NB_SEGMENTS = 5000
const NB_RESSOURCES = 200
const HORIZON = 30 * 24 * 3600
const FENETRE = 8 * 3600
const ECHELLE = 0.1 // px par seconde
const NB_VUES = 200

const segments = genererSegments(NB_SEGMENTS, NB_RESSOURCES, HORIZON, 42)
const index = indexerParRessource(segments)
const ressources = [...index.keys()]

function uneVue(debutFenetre) {
  const fenetre = { debut: debutFenetre, fin: debutFenetre + FENETRE }
  let rendus = 0
  for (const r of ressources) {
    rendus += decrireRendu(visiblesDans(index.get(r), fenetre), fenetre, ECHELLE).length
  }
  return rendus
}

// Mise en chauffe.
for (let i = 0; i < 20; i++) uneVue(Math.floor((i * HORIZON) / 20))

const durees = []
let totalRendus = 0
for (let i = 0; i < NB_VUES; i++) {
  const debut = Math.floor((i * HORIZON) / NB_VUES)
  const t0 = performance.now()
  totalRendus += uneVue(debut)
  durees.push(performance.now() - t0)
}
durees.sort((a, b) => a - b)
const p = q => durees[Math.min(durees.length - 1, Math.floor(q * durees.length))]

const mesure = {
  date: new Date().toISOString(),
  materiel: {
    plateforme: `${platform()} ${arch()}`,
    cpu: cpus()[0]?.model ?? 'inconnu',
    coeursLogiques: cpus().length,
    memoireTotaleMo: Math.round(totalmem() / 1048576),
  },
  node: process.version,
  scenario: {
    segments: NB_SEGMENTS,
    ressources: NB_RESSOURCES,
    horizonSecondes: HORIZON,
    fenetreSecondes: FENETRE,
    vues: NB_VUES,
    segmentsRendusTotal: totalRendus,
  },
  dureeMsVue: {
    min: durees[0],
    p50: p(0.5),
    p95: p(0.95),
    max: durees[durees.length - 1],
  },
}

writeFileSync(new URL('./dernier-mesure.json', import.meta.url), JSON.stringify(mesure, null, 2) + '\n')
console.log(JSON.stringify(mesure, null, 2))
