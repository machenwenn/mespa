// OPT-01/02/03 via l'adaptateur : le solveur CP-SAT tourne dans son processus Python
// isolé (venv du prototype localement, python3 + requirements.txt en CI).

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { chargerCas, resoudre, verifierAssignations, variante } from '../src/index.js'
import type { CasSolveur } from '../src/index.js'

const CAS_OPT01 = JSON.parse(readFileSync(fileURLToPath(new URL('../../../examples/solver.json', import.meta.url)), 'utf8')) as CasSolveur
const CAS_HUM01 = JSON.parse(readFileSync(fileURLToPath(new URL('../../prototype/cases/hum-01.json', import.meta.url)), 'utf8')) as CasSolveur

// Les tests d'exécution du solveur sont ignorés si aucun interpréteur Python avec
// ortools n'est disponible (job CI principal) ; le job dédié « solveur » les exécute.
const python = process.env.MESPA_PYTHON ?? (process.platform === 'win32'
  ? join(fileURLToPath(new URL('../../prototype/.venv/Scripts/python.exe', import.meta.url)))
  : join(fileURLToPath(new URL('../../prototype/.venv/bin/python', import.meta.url))))
const solveurDispo = spawnSync(python, ['-c', 'import ortools'], { stdio: 'ignore' }).status === 0
const avecSolveur = describe.skipIf(!solveurDispo)

avecSolveur('OPT-01 · cas discriminant, minimum prouvé', () => {
  it('trouve et prouve l’ordre [B, A] à retard pondéré nul', async () => {
    let solverPid: number | undefined
    const sortie = await resoudre(CAS_OPT01, { budgetSeconds: 30, seed: 0, threads: 1, onSolverStart: pid => { solverPid = pid } })
    expect(solverPid).toBeGreaterThan(0)
    expect(sortie.ok).toBe(true)
    if (!sortie.ok) return
    const r = sortie.resultat
    expect(r.status).toBe('OPTIMAL')
    expect(r.verified).toBe(true)
    expect(r.indicators.weightedTardiness).toBe(0)
    const ordre = [...r.assignments].sort((a, b) => a.start - b.start).map(a => a.jobId)
    expect(ordre).toEqual(['B', 'A'])
  }, 60_000)
})

avecSolveur('PERF-02 · ressources réelles du processus solveur', () => {
  it('mesure le temps, les CPU et la mémoire sans changer le résultat', async () => {
    const sortie = await resoudre(CAS_OPT01, { budgetSeconds: 30, seed: 42, threads: 1 })
    expect(sortie.ok).toBe(true)
    expect(sortie.metrics?.wallTimeMs).toBeGreaterThan(0)
    expect(sortie.metrics?.solverWallTimeMs).toBeGreaterThan(0)
    expect(sortie.metrics?.userCpuMs).toBeGreaterThanOrEqual(0)
    expect(sortie.metrics?.systemCpuMs).toBeGreaterThanOrEqual(0)
    expect(sortie.metrics?.maxRssKb).toBeGreaterThan(0)
    expect(sortie.metrics).toMatchObject({ threads: 1, seed: 42, budgetSeconds: 30 })
    if (sortie.ok) expect(sortie.resultat.status).toBe('OPTIMAL')
  }, 60_000)
})

avecSolveur('HUM-01 · trois travaux, deux personnes', () => {
  it('place deux travaux à 0 et le troisième à 3600', async () => {
    const sortie = await resoudre(CAS_HUM01, { budgetSeconds: 30 })
    expect(sortie.ok).toBe(true)
    if (!sortie.ok) return
    const starts = Object.fromEntries(sortie.resultat.assignments.map(a => [a.jobId, a.start]))
    const compteA0 = Object.values(starts).filter(s => s === 0).length
    expect(compteA0).toBe(2)
    expect(Object.values(starts).sort()).toEqual([0, 0, 3600])
  }, 60_000)
})

describe('OPT-02 · reproductibilité et statuts', () => {
  it.skipIf(!solveurDispo)('deux exécutions identiques donnent la même sortie métier', async () => {
    const opts = { budgetSeconds: 30, seed: 42, threads: 1 }
    const a = await resoudre(CAS_OPT01, opts)
    const b = await resoudre(CAS_OPT01, opts)
    expect(a.ok && b.ok).toBe(true)
    if (a.ok && b.ok) {
      expect(a.resultat.assignments).toEqual(b.resultat.assignments)
      expect(a.resultat.status).toBe(b.resultat.status)
      expect(a.resultat.indicators).toEqual(b.resultat.indicators)
    }
  }, 120_000)

  it.skipIf(!solveurDispo)('un budget infime ne produit pas de preuve d’optimalité', async () => {
    const sortie = await resoudre(CAS_HUM01, { budgetSeconds: 0.001, seed: 1 })
    expect(sortie.ok).toBe(true)
    if (sortie.ok) expect(sortie.resultat.status).not.toBe('OPTIMAL')
  }, 60_000)

  it.skipIf(!solveurDispo)('un modèle impossible est refusé en entrée (durée hors horizon)', async () => {
    const cas: CasSolveur = { caseId: 'IMP', unit: 'second', horizon: 100, machineCount: 1, jobs: [{ id: 'X', duration: 5000 }] }
    const sortie = await resoudre(cas, { budgetSeconds: 5 })
    expect(sortie.ok).toBe(false)
    if (!sortie.ok) expect(sortie.statut).toBe('INPUT_REJECTED')
  }, 60_000)

  it('une solution volontairement invalide est rejetée par le vérificateur indépendant', () => {
    // Deux travaux sur la même machine en même temps : violation RESOURCE_CAPACITY.
    const violations = verifierAssignations(CAS_OPT01, {
      status: 'OPTIMAL',
      assignments: [
        { jobId: 'A', machine: 'M1', start: 0, end: 5400 },
        { jobId: 'B', machine: 'M1', start: 0, end: 1800 },
      ],
    })
    expect(violations.some(v => v.code === 'RESOURCE_CAPACITY')).toBe(true)
  })
})

describe('CHG-02 · durées transmises à l’adaptateur', () => {
  const cas = (duration: number): CasSolveur => ({
    caseId: 'CHG-02',
    unit: 'second',
    horizon: 100_000,
    machineCount: 1,
    jobs: [{ id: 'OP-1', duration }],
  })

  it('conserve 36 000 s et les preuves de charge dans le cas validé', () => {
    const entree = { ...cas(36_000), expected: { chargeRuleVersion: 'CHG-02-rationnel-v1' } }
    expect(chargerCas(entree).jobs[0]?.duration).toBe(36_000)
    expect(chargerCas(entree).expected).toEqual(entree.expected)
  })

  it('refuse zéro et les durées non entières ou non finies sans les remplacer', () => {
    expect(() => chargerCas(cas(0))).toThrow('travail invalide')
    expect(() => chargerCas(cas(1.5))).toThrow('travail invalide')
    expect(() => chargerCas(cas(Number.NaN))).toThrow('travail invalide')
  })
})

avecSolveur('OPT-03 · variantes indépendantes, aucun effet engagé', () => {
  it('panne, urgence et heures supplémentaires produisent des variantes distinctes sans modifier le parent', () => {
    const avant = JSON.stringify(CAS_OPT01)
    const panne = variante(CAS_OPT01, [{ kind: 'breakdown', label: 'Panne M1', detail: 'M1 indisponible 2 h' }])
    const urgence = variante(CAS_OPT01, [{ kind: 'urgency', label: 'Urgence OF A', detail: 'Client prioritaire' }])
    const hs = variante(CAS_OPT01, [{ kind: 'overtime', label: 'Heures supplémentaires', detail: '+2 h' }])

    // Panne d'une machine sur un cas à 3 machines (HUM-01) : il en reste 2.
    expect(variante(CAS_HUM01, [{ kind: 'breakdown', label: 'Panne', detail: 'M1 HS' }]).cas.machineCount).toBe(2)
    expect(urgence.cas.jobs[0]?.weight).toBe((CAS_OPT01.jobs[0]?.weight ?? 1) * 10)
    expect(hs.cas.horizon).toBe(CAS_OPT01.horizon + 2 * 3600)
    expect(panne.hypotheses[0]?.label).toBe('Panne M1')
    // Le cas parent est intact : aucun effet engagé.
    expect(JSON.stringify(CAS_OPT01)).toBe(avant)
  })

  it('chaque variante se résout indépendamment avec son propre statut', async () => {
    const variantes = [
      variante(CAS_OPT01, [{ kind: 'urgency', label: 'Urgence', detail: 'poids x10' }]),
      variante(CAS_OPT01, [{ kind: 'overtime', label: 'HS', detail: '+2 h' }]),
    ]
    for (const v of variantes) {
      const sortie = await resoudre(v.cas, { budgetSeconds: 30 })
      expect(sortie.ok).toBe(true)
      if (sortie.ok) expect(['OPTIMAL', 'FEASIBLE']).toContain(sortie.resultat.status)
    }
  }, 120_000)
})
