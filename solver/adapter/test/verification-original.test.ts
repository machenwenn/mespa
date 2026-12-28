import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { validerSimulationInputCourante } from '@mespa/contracts'

import {
  createVer02Input,
  createVer02Result,
} from '../../../packages/contracts/test/ver-02-fixture.js'
import { VER02_MUTATIONS } from '../../../packages/contracts/test/ver-02-mutations.js'
import {
  resoudre,
  verifyIndustrialOutput,
  type CasIndustriel,
} from '../src/index.js'

const python = process.env.MESPA_PYTHON ?? (process.platform === 'win32'
  ? join(fileURLToPath(new URL('../../prototype/.venv/Scripts/python.exe', import.meta.url)))
  : join(fileURLToPath(new URL('../../prototype/.venv/bin/python', import.meta.url))))
const solverAvailable = spawnSync(python, ['-c', 'import ortools'], { stdio: 'ignore' }).status === 0
const withSolver = describe.skipIf(!solverAvailable)
const checkedAt = new Date('2027-01-11T08:00:00Z')

function input() {
  return validerSimulationInputCourante(createVer02Input())
}

function industrialCase(): CasIndustriel {
  return JSON.parse(readFileSync(new URL('./fixtures/ver-02-case.json', import.meta.url), 'utf8')) as CasIndustriel
}

withSolver('VER-02 · adaptateur avec photographie originale', () => {
  it('vérifie la sortie CP-SAT brute contre la photographie et non contre sa seule projection', async () => {
    const original = input()
    const output = await resoudre(industrialCase(), {
      pythonPath: python,
      photographie: original,
      checkedAt,
      budgetSeconds: 10,
    })
    expect(output.ok).toBe(true)
    if (!output.ok) return
    expect(output.resultat.verificationScope).toBe('original-snapshot')
    expect(output.resultat.engageable).toBe(true)
    expect(output.resultat.verification).toMatchObject({
      decision: 'ACCEPTED',
      physicalValid: true,
      complete: true,
      engagementCandidate: true,
      optimalityDeclared: true,
      optimalityCertified: false,
      violations: [],
    })
  }, 60_000)
})

describe('VER-02 · mutations à la frontière de l’adaptateur', () => {
  it.each(VER02_MUTATIONS)('refuse $id avec les codes attendus', mutation => {
    const candidate = createVer02Input()
    mutation.prepareInput?.(candidate)
    const original = validerSimulationInputCourante(candidate)
    const result = createVer02Result(original)
    mutation.mutate(original, result)
    const decision = verifyIndustrialOutput(original, result, checkedAt)
    expect(decision.decision).toBe('REJECTED')
    for (const code of mutation.codes) {
      expect(decision.violations).toContainEqual(expect.objectContaining({ code }))
    }
  })
})
